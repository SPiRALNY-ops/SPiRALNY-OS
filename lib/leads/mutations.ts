/**
 * Every change the team makes in Leads. Each one runs in a single transaction and writes a line
 * to the lead's history (spiral.lead_events) saying who did what. Inputs arrive already checked
 * (lib/leads/schemas.ts); the actor is the signed-in user's id.
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { findPerson } from "@/lib/people";
import { writeMarker } from "@/lib/sync/lease";
import { displayName } from "./format";
import type { CreateLeadInput, UpdateFieldInput } from "./schemas";
import { stageLabel, type ActionResult, type ContactChannel, type ContactOutcome, type Stage } from "./types";

type Tx = Pick<Db, "query">;

const ON_BOARD = "removed_at is null and origin <> 'lead_sheet'";
const NOT_ON_BOARD = { ok: false as const, error: "This lead isn't on the board any more. Refresh to see the latest." };

async function event(tx: Tx, personId: string, actorId: string | null, kind: string, data: Record<string, unknown> = {}) {
  await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, $3, $4::jsonb)", [
    personId,
    actorId,
    kind,
    JSON.stringify(data),
  ]);
}

/** A source set by hand changes Analytics' sign-ups by source: tell its cache (lib/analytics/index.ts). */
async function sourceChanged(tx: Tx) {
  await writeMarker(tx, "people_version", new Date().toISOString());
}

async function memberName(tx: Tx, userId: string): Promise<string | null> {
  const [row] = await tx.query<{ name: string }>(
    "select coalesce(full_name, email) as name from spiral.profiles where user_id = $1",
    [userId],
  );
  return row?.name ?? null;
}

async function onBoard(tx: Tx, id: string) {
  const [row] = await tx.query<{ id: string }>(`select id from spiral.people where id = $1 and ${ON_BOARD}`, [id]);
  return Boolean(row);
}

export async function createLead(db: Db, actorId: string, input: CreateLeadInput): Promise<ActionResult<{ id: string }>> {
  return db.transaction(async (tx) => {
    if (input.assignedTo && !(await memberName(tx, input.assignedTo))) return { ok: false, error: "That teammate can't be found." };
    const handSet = [
      ...(input.plan ? ["plan"] : []),
      ...(input.state ? ["state"] : []),
      ...(input.source ? ["source"] : []),
    ];
    const match = await findPerson(tx, { email: input.email, phone: input.phone });
    let id: string;
    if (match) {
      const name = displayName(match);
      if (match.removed_at) return { ok: false, code: "removed", id: match.id, error: `${name} was removed from Leads earlier.` };
      if (match.origin !== "lead_sheet") return { ok: false, code: "exists", id: match.id, error: `${name} is already in Leads.` };
      // Known only from the old lead sheet: they join the board now, with what was just entered.
      await tx.query(
        `update spiral.people set
           origin = 'manual', stage = 'new', stage_changed_at = now(), updated_at = now(),
           full_name = coalesce($2, full_name), email = coalesce(email, $3), phone = coalesce(phone, $4),
           plan = coalesce($5, plan), state = coalesce($6, state),
           source = coalesce($7, source), source_detail = case when $7::text is null then source_detail end,
           assigned_to = $8,
           edited_fields = array(select distinct unnest(edited_fields || $9::text[]))
         where id = $1`,
        [match.id, input.fullName, input.email, input.phone, input.plan, input.state, input.source, input.assignedTo, handSet],
      );
      id = match.id;
    } else {
      const [row] = await tx.query<{ id: string }>(
        `insert into spiral.people
           (full_name, email, phone, plan, state, source, assigned_to, stage, stage_changed_at, first_seen_at, origin, edited_fields)
         values ($1, $2, $3, $4, $5, coalesce($6, 'unknown'), $7, 'new', now(), now(), 'manual', $8::text[])
         on conflict (lower(email)) where email is not null do nothing
         returning id`,
        [input.fullName, input.email, input.phone, input.plan, input.state, input.source, input.assignedTo, handSet],
      );
      if (!row) {
        const other = await findPerson(tx, { email: input.email, phone: null });
        return { ok: false, code: "exists", id: other?.id, error: "Someone added this lead a moment ago." };
      }
      id = row.id;
    }
    await event(tx, id, actorId, "created", { via: "manual" });
    await emit(tx, { type: "lead.created", personId: id, data: { via: "manual" }, actorId });
    if (input.note) {
      const [note] = await tx.query<{ id: string }>(
        "insert into spiral.lead_notes (person_id, body, author_id) values ($1, $2, $3) returning id",
        [id, input.note, actorId],
      );
      await event(tx, id, actorId, "note", { noteId: note.id });
    }
    if (input.source) await sourceChanged(tx);
    return { ok: true, id };
  });
}

export async function moveStage(db: Db, actorId: string, input: { id: string; from: Stage; to: Stage }): Promise<ActionResult> {
  if (input.from === input.to) return { ok: true };
  return db.transaction(async (tx) => {
    // Moves only from the stage the person saw, so two people moving one card can't silently overwrite each other.
    const moved = await tx.query(
      `update spiral.people set stage = $3, stage_changed_at = now(), updated_at = now()
        where id = $1 and stage = $2 and ${ON_BOARD} returning id`,
      [input.id, input.from, input.to],
    );
    if (!moved.length) {
      const [now] = await tx.query<{ stage: Stage }>(`select stage from spiral.people where id = $1 and ${ON_BOARD}`, [input.id]);
      if (!now) return NOT_ON_BOARD;
      const [last] = await tx.query<{ actor_id: string | null; name: string | null }>(
        `select e.actor_id, coalesce(pr.full_name, pr.email) as name
           from spiral.lead_events e left join spiral.profiles pr on pr.user_id = e.actor_id
          where e.person_id = $1 and e.kind = 'stage' order by e.at desc, e.id desc limit 1`,
        [input.id],
      );
      const who = !last ? "Someone" : last.actor_id === null ? "Spiral OS" : last.actor_id === actorId ? "You" : (last.name ?? "Someone");
      return { ok: false, code: "moved", error: `${who} moved this lead to ${stageLabel(now.stage)} a moment ago.` };
    }
    await event(tx, input.id, actorId, "stage", { from: input.from, to: input.to });
    await emit(tx, { type: "stage.changed", personId: input.id, data: { from: input.from, to: input.to, reason: "hand" }, actorId });
    return { ok: true };
  });
}

export async function updateField(db: Db, actorId: string, input: UpdateFieldInput): Promise<ActionResult> {
  const { id, field, value } = input;
  return db.transaction(async (tx) => {
    // `field` is one of the fixed column names in the schema, never free text.
    const [p] = await tx.query<{ value: string | null; email: string | null; phone: string | null }>(
      `select ${field}::text as value, email, phone from spiral.people where id = $1 and ${ON_BOARD} for update`,
      [id],
    );
    if (!p) return NOT_ON_BOARD;
    if ((p.value ?? null) === (value ?? null)) return { ok: true };
    if ((field === "email" && !value && !p.phone) || (field === "phone" && !value && !p.email)) {
      return { ok: false, error: "Keep an email or a phone number, so the team can reach them." };
    }
    if (field === "email" && value) {
      const [other] = await tx.query<{ id: string; full_name: string | null; email: string | null; phone: string | null }>(
        "select id, full_name, email, phone from spiral.people where lower(email) = lower($1) and id <> $2",
        [value, id],
      );
      if (other) return { ok: false, code: "exists", id: other.id, error: `${displayName(other)} already has this email.` };
    }
    await tx.query(
      `update spiral.people set ${field} = $2, updated_at = now(),
              ${field === "source" ? "source_detail = null," : ""}
              edited_fields = case when $3 = any(edited_fields) then edited_fields else array_append(edited_fields, $3) end
        where id = $1`,
      [id, value, field],
    );
    await event(tx, id, actorId, "field", { field, from: p.value, to: value });
    if (field === "source") await sourceChanged(tx);
    return { ok: true };
  });
}

export async function logContact(
  db: Db,
  actorId: string,
  input: { id: string; channel: ContactChannel; outcome: ContactOutcome },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [p] = await tx.query<{ stage: Stage }>(
      `update spiral.people set first_contacted_at = coalesce(first_contacted_at, now()), last_contacted_at = now(), updated_at = now()
        where id = $1 and ${ON_BOARD} returning stage`,
      [input.id],
    );
    if (!p) return NOT_ON_BOARD;
    await event(tx, input.id, actorId, "contact", { channel: input.channel, outcome: input.outcome });
    await emit(tx, { type: "contact.made", personId: input.id, data: { channel: input.channel, outcome: input.outcome }, actorId });
    // The first call, text or email moves a new lead along on its own.
    if (p.stage === "new") {
      await tx.query("update spiral.people set stage = 'contacted', stage_changed_at = now() where id = $1", [input.id]);
      await event(tx, input.id, actorId, "stage", { from: "new", to: "contacted", reason: "contact" });
      await emit(tx, { type: "stage.changed", personId: input.id, data: { from: "new", to: "contacted", reason: "contact" }, actorId });
    }
    return { ok: true };
  });
}

export async function addNote(db: Db, actorId: string, input: { id: string; body: string }): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    if (!(await onBoard(tx, input.id))) return NOT_ON_BOARD;
    const [note] = await tx.query<{ id: string }>(
      "insert into spiral.lead_notes (person_id, body, author_id) values ($1, $2, $3) returning id",
      [input.id, input.body, actorId],
    );
    await event(tx, input.id, actorId, "note", { noteId: note.id });
    return { ok: true };
  });
}

async function ownNote(tx: Tx, actorId: string, noteId: string): Promise<{ person_id: string } | ActionResult> {
  const [note] = await tx.query<{ person_id: string; author_id: string | null }>(
    "select person_id, author_id from spiral.lead_notes where id = $1 and deleted_at is null",
    [noteId],
  );
  if (!note) return { ok: false, error: "That note was deleted. Refresh to see the latest." };
  if (note.author_id !== actorId) return { ok: false, error: "Only the person who wrote a note can change it." };
  return note;
}

export async function editNote(db: Db, actorId: string, input: { noteId: string; body: string }): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const note = await ownNote(tx, actorId, input.noteId);
    if ("ok" in note) return note;
    await tx.query("update spiral.lead_notes set body = $2, updated_at = now() where id = $1", [input.noteId, input.body]);
    await event(tx, note.person_id, actorId, "note_edited", { noteId: input.noteId });
    return { ok: true };
  });
}

export async function deleteNote(db: Db, actorId: string, input: { noteId: string }): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const note = await ownNote(tx, actorId, input.noteId);
    if ("ok" in note) return note;
    await tx.query("update spiral.lead_notes set deleted_at = now() where id = $1", [input.noteId]);
    await event(tx, note.person_id, actorId, "note_deleted", { noteId: input.noteId });
    return { ok: true };
  });
}

export async function addTask(
  db: Db,
  actorId: string,
  input: { id: string; title: string; dueOn: string | null; dueTime?: string | null; assignedTo: string | null },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    if (!(await onBoard(tx, input.id))) return NOT_ON_BOARD;
    if (input.assignedTo && !(await memberName(tx, input.assignedTo))) return { ok: false, error: "That teammate can't be found." };
    const dueTime = input.dueOn ? (input.dueTime ?? null) : null;
    const [task] = await tx.query<{ id: string }>(
      "insert into spiral.lead_tasks (person_id, title, due_on, due_time, assigned_to, created_by) values ($1, $2, $3::date, $4::time, $5, $6) returning id",
      [input.id, input.title, input.dueOn, dueTime, input.assignedTo, actorId],
    );
    await event(tx, input.id, actorId, "task_added", { taskId: task.id, title: input.title, dueOn: input.dueOn, ...(dueTime ? { dueTime } : {}) });
    return { ok: true };
  });
}

/**
 * Changes a task: the keys given change, the rest stay (a quick move sends only the day, so it never
 * undoes a teammate's new words). A time goes with its day. One history line, only when something changed.
 */
export async function editTask(
  db: Db,
  actorId: string,
  input: { taskId: string; title?: string; dueOn?: string | null; dueTime?: string | null; assignedTo?: string | null },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [task] = await tx.query<{ person_id: string; title: string; due_on: string | null; due_time: string | null; assigned_to: string | null }>(
      `select person_id, title, due_on::text as due_on, to_char(due_time, 'HH24:MI') as due_time, assigned_to::text as assigned_to
         from spiral.lead_tasks where id = $1 for update`,
      [input.taskId],
    );
    if (!task) return { ok: false, error: "That task was deleted. Refresh to see the latest." };
    if (!(await onBoard(tx, task.person_id))) return NOT_ON_BOARD;
    const title = input.title ?? task.title;
    const dueOn = input.dueOn !== undefined ? input.dueOn : task.due_on;
    const dueTime = dueOn ? (input.dueTime !== undefined ? input.dueTime : task.due_time) : null;
    const assignedTo = input.assignedTo !== undefined ? input.assignedTo : task.assigned_to;
    if (assignedTo && assignedTo !== task.assigned_to && !(await memberName(tx, assignedTo))) return { ok: false, error: "That teammate can't be found." };
    const moved = dueOn !== task.due_on || dueTime !== task.due_time;
    const renamed = title !== task.title;
    const reassigned = assignedTo !== task.assigned_to;
    if (!moved && !renamed && !reassigned) return { ok: true };
    await tx.query("update spiral.lead_tasks set title = $2, due_on = $3::date, due_time = $4::time, assigned_to = $5 where id = $1", [
      input.taskId,
      title,
      dueOn,
      dueTime,
      assignedTo,
    ]);
    await event(tx, task.person_id, actorId, "task_edited", {
      taskId: input.taskId,
      title,
      ...(renamed ? { was: task.title } : {}),
      ...(moved ? { dueOn, dueTime } : {}),
      ...(reassigned ? { toName: assignedTo ? await memberName(tx, assignedTo) : null } : {}),
    });
    return { ok: true };
  });
}

async function taskChange(db: Db, actorId: string, taskId: string, sql: string, kind: string): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    // A lead taken off the board keeps its tasks as they were, like everything else on it.
    const [owner] = await tx.query<{ person_id: string }>("select person_id from spiral.lead_tasks where id = $1", [taskId]);
    if (owner && !(await onBoard(tx, owner.person_id))) return NOT_ON_BOARD;
    const [task] = await tx.query<{ person_id: string; title: string }>(sql, [taskId, actorId]);
    // Already done / already reopened / already deleted by someone else: nothing to do.
    if (task) await event(tx, task.person_id, actorId, kind, { taskId, title: task.title });
    return { ok: true };
  });
}

export const completeTask = (db: Db, actorId: string, input: { taskId: string }) =>
  taskChange(
    db,
    actorId,
    input.taskId,
    "update spiral.lead_tasks set done_at = now(), done_by = $2 where id = $1 and done_at is null returning person_id, title",
    "task_done",
  );

export const reopenTask = (db: Db, actorId: string, input: { taskId: string }) =>
  taskChange(
    db,
    actorId,
    input.taskId,
    "update spiral.lead_tasks set done_at = null, done_by = null where id = $1 and done_at is not null and $2::uuid is not null returning person_id, title",
    "task_reopened",
  );

export const deleteTask = (db: Db, actorId: string, input: { taskId: string }) =>
  taskChange(
    db,
    actorId,
    input.taskId,
    "delete from spiral.lead_tasks where id = $1 and $2::uuid is not null returning person_id, title",
    "task_deleted",
  );

/** `changed` is false when the lead already had that assignee (a teammate got there first). */
export async function assign(db: Db, actorId: string, input: { id: string; userId: string | null }): Promise<ActionResult<{ changed: boolean }>> {
  return db.transaction(async (tx) => {
    const toName = input.userId ? await memberName(tx, input.userId) : null;
    if (input.userId && !toName) return { ok: false, error: "That teammate can't be found." };
    const rows = await tx.query(
      `update spiral.people set assigned_to = $2, updated_at = now()
        where id = $1 and ${ON_BOARD} and assigned_to is distinct from $2::uuid returning id`,
      [input.id, input.userId],
    );
    if (!rows.length) return (await onBoard(tx, input.id)) ? { ok: true, changed: false } : NOT_ON_BOARD;
    await event(tx, input.id, actorId, "assigned", { to: input.userId, toName });
    return { ok: true, changed: true };
  });
}

/** `changed` is false when the lead had already left Leads (someone removed it first). */
export async function removeLead(db: Db, actorId: string, input: { id: string }): Promise<ActionResult<{ changed: boolean }>> {
  return db.transaction(async (tx) => {
    const rows = await tx.query(
      `update spiral.people set removed_at = now(), removed_by = $2, updated_at = now() where id = $1 and ${ON_BOARD} returning id`,
      [input.id, actorId],
    );
    if (rows.length) {
      await event(tx, input.id, actorId, "removed");
      await emit(tx, { type: "lead.removed", personId: input.id, actorId });
    }
    return { ok: true, changed: rows.length > 0 };
  });
}

/** `onlyMine`: an Undo, which puts back only a removal this person made (never a teammate's). */
export async function restoreLead(db: Db, actorId: string, input: { id: string; onlyMine?: boolean }): Promise<ActionResult<{ changed: boolean }>> {
  return db.transaction(async (tx) => {
    const rows = await tx.query(
      `update spiral.people set removed_at = null, removed_by = null, updated_at = now()
        where id = $1 and removed_at is not null and origin <> 'lead_sheet' and (not $3 or removed_by = $2) returning id`,
      [input.id, actorId, input.onlyMine === true],
    );
    if (rows.length) await event(tx, input.id, actorId, "restored");
    return { ok: true, changed: rows.length > 0 };
  });
}
