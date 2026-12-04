/**
 * Settings for sending (lib/messaging/settings.ts), each person's own alert cell and signature,
 * message templates, tags and the opt-out list: what the Settings page reads and changes. Every
 * change runs in a transaction, and changes to a lead (a tag removed everywhere, an opt-out lifted)
 * leave a line in that lead's history.
 */
import type { Db } from "@/lib/db/types";
import type { ActionResult } from "@/lib/leads/types";
import { searchDigits, toE164 } from "@/lib/phone";
import { suppress } from "./outbox";
import { unsuppress } from "./inbound";
import { unknownFields } from "./render";
import { normalizeAddress } from "./settings";
import { unshout } from "@/lib/leads/format";
import { liftProblem, SUPPRESSION_LABELS, type Channel, type SuppressionReason } from "./types";

type Tx = Pick<Db, "query">;

// ---- Each person's own -----------------------------------------------------------------------

export type MyProfile = { cellPhone: string | null; textAlerts: boolean; emailSignature: string | null };

export async function readProfile(db: Tx, userId: string): Promise<MyProfile> {
  const [p] = await db.query<{ cell_phone: string | null; text_alerts: boolean; email_signature: string | null }>(
    "select cell_phone, text_alerts, email_signature from spiral.profiles where user_id = $1",
    [userId],
  );
  return { cellPhone: p?.cell_phone ?? null, textAlerts: p?.text_alerts ?? true, emailSignature: p?.email_signature ?? null };
}

export async function saveProfile(db: Db, userId: string, input: { cellPhone: string | null; textAlerts: boolean; emailSignature: string | null }): Promise<ActionResult> {
  const cell = input.cellPhone ? toE164(input.cellPhone) : null;
  if (input.cellPhone && !cell) return { ok: false, error: "That cell number doesn't look right." };
  const rows = await db.query(
    "update spiral.profiles set cell_phone = $2, text_alerts = $3, email_signature = $4 where user_id = $1 returning user_id",
    [userId, cell, input.textAlerts, input.emailSignature?.trim() || null],
  );
  return rows.length ? { ok: true } : { ok: false, error: "Your login has no Spiral OS profile yet. Ask OpsLabs." };
}

// ---- Templates --------------------------------------------------------------------------------

export type TemplateRow = { id: string; name: string; channel: Channel; subject: string | null; body: string; format: "text" | "html"; updated: string };

export async function listTemplates(db: Tx): Promise<TemplateRow[]> {
  const rows = await db.query<Omit<TemplateRow, "updated"> & { updated_at: Date | string }>(
    "select id, name, channel, subject, body, format, updated_at from spiral.message_templates where archived_at is null order by channel, lower(name)",
  );
  return rows.map(({ updated_at, ...t }) => ({ ...t, updated: new Date(updated_at).toISOString() }));
}

export type TemplateInput = { id: string | null; name: string; channel: Channel; subject: string | null; body: string; format: "text" | "html" };

export async function saveTemplate(db: Db, actorId: string, t: TemplateInput): Promise<ActionResult<{ id: string }>> {
  const name = t.name.trim();
  if (!name) return { ok: false, error: "Name the template." };
  if (!t.body.trim()) return { ok: false, error: "Write the message." };
  if (t.channel === "sms" && t.format === "html") return { ok: false, error: "A text can't be a designed email." };
  if (t.channel === "email" && !t.subject?.trim()) return { ok: false, error: "Give the email a subject." };
  const unknown = unknownFields(`${t.subject ?? ""} ${t.body}`);
  if (unknown.length) return { ok: false, error: `Spiral OS doesn't know ${unknown.map((k) => `{{${k}}}`).join(", ")}. Use “Insert a field” to pick one.` };
  return db.transaction(async (tx) => {
    const [clash] = await tx.query<{ id: string }>(
      "select id from spiral.message_templates where channel = $1 and lower(name) = lower($2) and archived_at is null and id is distinct from $3::uuid",
      [t.channel, name, t.id],
    );
    if (clash) return { ok: false, error: `There's already a ${t.channel === "email" ? "email" : "text"} template called “${name}”.` };
    const subject = t.channel === "email" ? t.subject!.trim() : null;
    if (t.id) {
      const [row] = await tx.query<{ id: string }>(
        `update spiral.message_templates set name = $2, subject = $3, body = $4, format = $5, updated_by = $6, updated_at = now()
          where id = $1 and archived_at is null and channel = $7 returning id`,
        [t.id, name, subject, t.body, t.format, actorId, t.channel],
      );
      return row ? { ok: true, id: row.id } : { ok: false, error: "That template was deleted. Refresh to see the latest." };
    }
    const [row] = await tx.query<{ id: string }>(
      `insert into spiral.message_templates (name, channel, subject, body, format, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6) returning id`,
      [name, t.channel, subject, t.body, t.format, actorId],
    );
    return { ok: true, id: row.id };
  });
}

/** Deleting keeps the template for messages already sent with it (they point at it); it just leaves the list. */
export async function archiveTemplate(db: Db, actorId: string, input: { id: string }): Promise<ActionResult> {
  await db.query("update spiral.message_templates set archived_at = now(), updated_by = $2 where id = $1 and archived_at is null", [input.id, actorId]);
  return { ok: true };
}

// ---- Tags -------------------------------------------------------------------------------------

export async function renameTag(db: Db, _actorId: string, input: { id: string; name: string }): Promise<ActionResult> {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, error: "Name the tag." };
  return db.transaction(async (tx) => {
    const [clash] = await tx.query("select 1 from spiral.tags where lower(name) = lower($1) and id <> $2", [name, input.id]);
    if (clash) return { ok: false, error: `There's already a tag called “${name}”.` };
    const rows = await tx.query("update spiral.tags set name = $2 where id = $1 returning id", [input.id, name]);
    return rows.length ? { ok: true } : { ok: false, error: "That tag was deleted. Refresh to see the latest." };
  });
}

/** Takes the tag off everyone who has it (each of them gets a history line), then deletes it. */
export async function deleteTag(db: Db, actorId: string, input: { id: string }): Promise<ActionResult<{ people: number }>> {
  return db.transaction(async (tx) => {
    const [tag] = await tx.query<{ name: string }>("select name from spiral.tags where id = $1 for update", [input.id]);
    if (!tag) return { ok: true, people: 0 };
    const people = await tx.query<{ person_id: string }>("delete from spiral.person_tags where tag_id = $1 returning person_id", [input.id]);
    for (const p of people) {
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'tag_removed', $3::jsonb)", [
        p.person_id,
        actorId,
        JSON.stringify({ tagId: input.id, tag: tag.name }),
      ]);
    }
    await tx.query("delete from spiral.tags where id = $1", [input.id]);
    return { ok: true, people: people.length };
  });
}

// ---- Opt-outs ---------------------------------------------------------------------------------

export type OptOut = { channel: Channel | "call"; address: string; reason: SuppressionReason; label: string; at: string };
/** One person (or, when no lead has the address, one address) and everything they're opted out of. */
export type OptOutGroup = {
  key: string;
  person: { id: string; name: string | null; email: string | null; phone: string | null } | null;
  optOuts: OptOut[];
  /** The newest of their opt-outs. */
  at: string;
};

/**
 * The opt-out list, one row per person: newest first, a page at a time. Searches the address, and the
 * lead's name, email and phone, so typing a name finds all of that person's opt-outs.
 */
export async function listOptOuts(db: Tx, opts: { q: string; limit: number; offset?: number }): Promise<{ groups: OptOutGroup[]; total: number }> {
  const q = opts.q.trim();
  const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`).toLowerCase()}%` : null;
  const digits = searchDigits(q);
  const params: unknown[] = [like, digits ? `%${digits}%` : null];
  const rowsCte = `with s as (
      select s.channel, s.address, s.reason, s.created_at, p.id as person_id, p.full_name, p.email, p.phone,
             coalesce(p.id::text, case when s.channel = 'email' then 'email:' else 'phone:' end || s.address) as gkey
        from spiral.suppressions s
        left join lateral (
          select id, full_name, email, phone from spiral.people
           where (s.channel = 'email' and lower(email) = s.address)
              or (s.channel <> 'email' and phone = (case when s.address ~ '^\\+1[0-9]{10}$' then substr(s.address, 3) else substr(s.address, 2) end))
           limit 1
        ) p on true
       where $1::text is null
          or s.address like $1 or lower(p.full_name) like $1 or lower(p.email) like $1
          or ($2::text is not null and (s.address like $2 or p.phone like $2))
    )`;
  const [rows, [count]] = await Promise.all([
    db.query<{
      gkey: string;
      channel: OptOut["channel"];
      address: string;
      reason: SuppressionReason;
      created_at: Date | string;
      person_id: string | null;
      full_name: string | null;
      email: string | null;
      phone: string | null;
      latest: Date | string;
    }>(
      `${rowsCte}, g as (
         select gkey, max(created_at) as latest from s group by gkey order by latest desc, gkey limit $3 offset $4
       )
       select s.*, g.latest from s join g using (gkey) order by g.latest desc, g.gkey, s.created_at desc, s.channel`,
      [...params, opts.limit, opts.offset ?? 0],
    ),
    db.query<{ n: number }>(`${rowsCte} select count(distinct gkey)::int as n from s`, params),
  ]);
  const groups: OptOutGroup[] = [];
  for (const r of rows) {
    let g = groups.at(-1);
    if (g?.key !== r.gkey) {
      g = {
        key: r.gkey,
        person: r.person_id ? { id: r.person_id, name: r.full_name ? unshout(r.full_name) : null, email: r.email, phone: r.phone } : null,
        optOuts: [],
        at: new Date(r.latest).toISOString(),
      };
      groups.push(g);
    }
    g.optOuts.push({ channel: r.channel, address: r.address, reason: r.reason, label: SUPPRESSION_LABELS[r.reason], at: new Date(r.created_at).toISOString() });
  }
  return { groups, total: count?.n ?? 0 };
}

async function personFor(tx: Tx, channel: string, address: string): Promise<string | null> {
  const [p] = await tx.query<{ id: string }>(
    channel === "email" ? "select id from spiral.people where lower(email) = $1 limit 1" : "select id from spiral.people where phone = $1 limit 1",
    [channel === "email" ? address : address.startsWith("+1") && address.length === 12 ? address.slice(2) : address.slice(1)],
  );
  return p?.id ?? null;
}

export async function addOptOut(db: Db, actorId: string, input: { channel: Channel | "call"; address: string }): Promise<ActionResult> {
  const address = normalizeAddress(input.address);
  if (!address || (input.channel === "email") !== address.includes("@")) {
    return { ok: false, error: input.channel === "email" ? "That email doesn't look right." : "That phone number doesn't look right." };
  }
  return db.transaction(async (tx) => {
    const added = await suppress(tx, { channel: input.channel, address, reason: "by_hand", actorId, personId: await personFor(tx, input.channel, address) });
    return added ? { ok: true } : { ok: false, error: "That one is already on the list." };
  });
}

export async function removeOptOut(
  db: Db,
  actorId: string,
  input: { channel: Channel | "call"; address: string; theyAsked?: boolean },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [s] = await tx.query<{ reason: SuppressionReason }>("select reason from spiral.suppressions where channel = $1 and address = $2", [input.channel, input.address]);
    if (!s) return { ok: true };
    const problem = liftProblem(s.reason, input.theyAsked);
    if (problem) return { ok: false, ...problem };
    await unsuppress(tx, { channel: input.channel, address: input.address, actorId, personId: await personFor(tx, input.channel, input.address), via: "by_hand" });
    return { ok: true };
  });
}

/** Where "Send a test to me" goes: the person's own login email, or their cell. */
export async function testAddress(db: Tx, userId: string, channel: Channel): Promise<string | null> {
  const [p] = await db.query<{ email: string; cell_phone: string | null }>("select email, cell_phone from spiral.profiles where user_id = $1", [userId]);
  if (!p) return null;
  return channel === "email" ? p.email.toLowerCase() : p.cell_phone;
}
