/**
 * The HighLevel import's database writes. Every write is idempotent (keyed by HighLevel's own ids),
 * so a step cut short by a deploy, or a change check reading an overlapping window, never makes a
 * second copy of anything. Nothing here sends a message or alerts anyone: imported conversations
 * arrive read and marked done, and history lines say they came from HighLevel.
 */
import type { Db } from "@/lib/db/types";
import { suppress } from "@/lib/messaging/outbox";
import { htmlToText } from "@/lib/messaging/render";
import { findPerson } from "@/lib/people";
import { toE164, toStoredPhone } from "@/lib/phone";
import { recordingUrl, type HlContact, type HlNote, type HlSubmission } from "@/lib/sources/highlevel";
import {
  cleanValue,
  contactEmail,
  contactName,
  contactPhone,
  isSecret,
  mergeFacts,
  optedOutChannels,
  planFrom,
  stateOf,
  type Facts,
  type ImportedMessage,
  type OptOutChannel,
  type Placement,
} from "./map";
import type { ArchiveRow, Ref } from "./types";

type Tx = Pick<Db, "query">;

// ---------------------------------------------------------------------------------------------
// The archive and opt-outs

/** The contact's custom fields by HighLevel name: no secrets, no files, no placeholders. */
export function archiveFields(c: HlContact, ref: Ref): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of c.customFields ?? []) {
    const def = ref.fields[f.id];
    if (!def || def.target.to === "skip" || def.target.to === "file" || isSecret(def.name)) continue;
    const v = cleanValue(f.value);
    if (v) out[def.name] = v;
  }
  return out;
}

/**
 * Saves one page of contacts to the archive and applies opt-out changes: a channel newly
 * opted out in HighLevel is added to Spiral OS's opt-outs; one HighLevel no longer blocks is
 * removed again only if it was imported (an opt-out recorded in Spiral OS itself always stays).
 */
export async function saveContacts(tx: Tx, contacts: HlContact[], ref: Ref): Promise<{ added: number; removed: number }> {
  if (!contacts.length) return { added: 0, removed: 0 };
  const prev = new Map(
    (
      await tx.query<{ contact_id: string; opted_out: OptOutChannel[]; person_id: string | null; email: string | null; phone: string | null }>(
        "select contact_id, opted_out, person_id, email, phone from spiral.highlevel_contacts where contact_id = any($1::text[])",
        [contacts.map((c) => c.id)],
      )
    ).map((r) => [r.contact_id, r]),
  );
  const rows = contacts.map((c) => ({
    contact_id: c.id,
    full_name: contactName(c),
    email: contactEmail(c),
    phone: contactPhone(c)?.e164 ?? null,
    tags: (c.tags ?? []).map((t) => t.trim()).filter(Boolean),
    source: c.source?.trim() || null,
    state: c.state?.trim() || null,
    assigned_user: c.assignedTo || null,
    opted_out: optedOutChannels(c),
    date_added: c.dateAdded ?? null,
    date_updated: c.dateUpdated ?? null,
    last_activity: c.lastActivity ?? null,
    fields: archiveFields(c, ref),
  }));
  await tx.query(
    `insert into spiral.highlevel_contacts as h
       (contact_id, full_name, email, phone, tags, source, state, assigned_user, opted_out, date_added, date_updated, last_activity, fields, read_at)
     select r.contact_id, r.full_name, r.email, r.phone,
            array(select jsonb_array_elements_text(r.tags)), r.source, r.state, r.assigned_user,
            array(select jsonb_array_elements_text(r.opted_out)), r.date_added, r.date_updated, r.last_activity, r.fields, now()
       from jsonb_to_recordset($1::jsonb) as r(contact_id text, full_name text, email text, phone text, tags jsonb, source text, state text,
            assigned_user text, opted_out jsonb, date_added timestamptz, date_updated timestamptz, last_activity timestamptz, fields jsonb)
     on conflict (contact_id) do update set
       full_name = excluded.full_name, email = excluded.email, phone = excluded.phone, tags = excluded.tags,
       source = excluded.source, state = excluded.state, assigned_user = excluded.assigned_user, opted_out = excluded.opted_out,
       date_added = excluded.date_added, date_updated = excluded.date_updated, last_activity = excluded.last_activity,
       fields = excluded.fields, read_at = now(), gone_at = null`,
    [JSON.stringify(rows)],
  );

  let added = 0;
  let removed = 0;
  for (const r of rows) {
    const before = prev.get(r.contact_id);
    const old = new Set(before?.opted_out ?? []);
    const now = new Set(r.opted_out);
    const address = (ch: OptOutChannel) => (ch === "email" ? r.email : r.phone);
    const addressBefore = (ch: OptOutChannel) => (ch === "email" ? before?.email : before?.phone) ?? null;
    // A channel newly blocked in HighLevel, or a blocked one at a new address (a new email or number
    // while opted out is blocked too). One HighLevel already blocked at this address isn't added
    // again: an opt-out Marcel lifted (or a START) stays lifted until HighLevel blocks it anew.
    for (const ch of now) {
      const a = address(ch);
      if (!a) continue;
      const same = old.has(ch) && (ch === "email" ? addressBefore(ch)?.toLowerCase() === a.toLowerCase() : addressBefore(ch) === a);
      if (same) continue;
      if (await suppress(tx, { channel: ch, address: a, reason: "imported", detail: "Do not disturb in HighLevel", personId: before?.person_id ?? null })) added++;
    }
    for (const ch of old) {
      if (now.has(ch)) continue;
      // Lifted: the opt-out was kept at the address HighLevel had then (it may have changed too).
      const a = addressBefore(ch) ?? address(ch);
      if (!a) continue;
      // Another HighLevel contact with the same address (a duplicate) still blocks it: it stays.
      const [still] = await tx.query(
        `select 1 from spiral.highlevel_contacts
          where contact_id <> $1 and $2 = any(opted_out) and (case when $2 = 'email' then lower(email) = lower($3) else phone = $3 end) limit 1`,
        [r.contact_id, ch, a],
      );
      if (still) continue;
      const gone = await tx.query("delete from spiral.suppressions where channel = $1 and address = $2 and reason = 'imported' returning address", [ch, a]);
      if (gone.length) {
        removed++;
        if (before?.person_id)
          await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'opted_in', $2::jsonb)", [
            before.person_id,
            JSON.stringify({ channel: ch, via: "highlevel" }),
          ]);
      }
    }
  }
  return { added, removed };
}

/**
 * Adds what a step learned about each contact to what was known (contacts not in the archive are
 * ignored). `staged` (a full read): into `facts_next`, swapped in by `swapStagedFacts` once every
 * signal is read; otherwise (a change check) straight into `facts`. A contact with nothing staged
 * (the swap already happened, and a replayed last page arrives after it) gets them in `facts`:
 * adding is idempotent, so a replay changes nothing.
 */
export async function addFacts(tx: Tx, updates: Map<string, Facts>, staged = false): Promise<number> {
  if (!updates.size) return 0;
  const current = await tx.query<{ contact_id: string; facts: Facts | null; into_next: boolean }>(
    staged
      ? "select contact_id, coalesce(facts_next, facts) as facts, facts_next is not null as into_next from spiral.highlevel_contacts where contact_id = any($1::text[])"
      : "select contact_id, facts, false as into_next from spiral.highlevel_contacts where contact_id = any($1::text[])",
    [[...updates.keys()]],
  );
  const rows = current.map((r) => ({ contact_id: r.contact_id, into_next: r.into_next, facts: mergeFacts(r.facts ?? {}, updates.get(r.contact_id)!) }));
  if (!rows.length) return 0;
  await tx.query(
    `update spiral.highlevel_contacts h
        set facts_next = case when r.into_next then r.facts else h.facts_next end,
            facts = case when r.into_next then h.facts else r.facts end,
            read_at = now()
       from jsonb_to_recordset($1::jsonb) as r(contact_id text, into_next boolean, facts jsonb)
      where h.contact_id = r.contact_id and (case when r.into_next then h.facts_next else h.facts end) is distinct from r.facts`,
    [JSON.stringify(rows)],
  );
  return rows.length;
}

/**
 * A full read's facts, all gathered: they become the facts (in one statement). Only rows with
 * something staged: a replay after the swap (nothing staged any more) leaves every fact as it is.
 */
export async function swapStagedFacts(tx: Tx): Promise<void> {
  await tx.query("update spiral.highlevel_contacts set facts = facts_next, facts_next = null where facts_next is not null");
}

export const collect = (map: Map<string, Facts>, id: string | null | undefined, f: Facts) => {
  if (!id || !Object.keys(f).length) return;
  map.set(id, mergeFacts(map.get(id) ?? {}, f));
};

// ---------------------------------------------------------------------------------------------
// People

/** Spiral OS logins by HighLevel user id (matched on email), and HighLevel users' names. */
export type Team = { profileOf: Map<string, string>; nameOf: Map<string, string> };

export async function teamFor(tx: Tx, ref: Ref): Promise<Team> {
  const profiles = await tx.query<{ user_id: string; email: string | null }>("select user_id, lower(email) as email from spiral.profiles where email is not null");
  const byEmail = new Map(profiles.map((p) => [p.email, p.user_id]));
  const profileOf = new Map<string, string>();
  const nameOf = new Map<string, string>();
  for (const [id, u] of Object.entries(ref.users)) {
    const p = u.email ? byEmail.get(u.email.toLowerCase()) : undefined;
    if (p) profileOf.set(id, p);
    if (u.name) nameOf.set(id, u.name);
  }
  return { profileOf, nameOf };
}

/** Custom field definitions the import needs, created once each (matched by key, then by name). */
export async function ensureFieldDefs(tx: Tx, wanted: { key: string; label: string; kind: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>(); // wanted key -> actual key
  if (!wanted.length) return out;
  const defs = await tx.query<{ key: string; label: string; archived_at: Date | null }>("select key, label, archived_at from spiral.custom_fields");
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const byLabel = new Map(defs.filter((d) => !d.archived_at).map((d) => [d.label.toLowerCase(), d.key]));
  for (const w of wanted) {
    if (out.has(w.key)) continue;
    if (byKey.has(w.key)) {
      out.set(w.key, w.key);
      continue;
    }
    const sameName = byLabel.get(w.label.toLowerCase());
    if (sameName) {
      out.set(w.key, sameName);
      continue;
    }
    const [{ next }] = await tx.query<{ next: number }>("select coalesce(max(position), 0) + 1 as next from spiral.custom_fields");
    await tx.query("insert into spiral.custom_fields (key, label, kind, position) values ($1, $2, $3, $4) on conflict (key) do nothing", [w.key, w.label, w.kind, next]);
    byKey.set(w.key, { key: w.key, label: w.label, archived_at: null });
    byLabel.set(w.label.toLowerCase(), w.key);
    out.set(w.key, w.key);
  }
  return out;
}

/** The person's custom field values and license number from the archive row's HighLevel fields. */
export function personFields(row: Pick<ArchiveRow, "fields">, ref: Ref): { license: string | null; agentTitle: string | null; values: { key: string; label: string; kind: string; value: string }[] } {
  const byName = new Map(Object.values(ref.fields).map((f) => [f.name, f.target]));
  let license: string | null = null;
  let agentTitle: string | null = null;
  const values: { key: string; label: string; kind: string; value: string }[] = [];
  for (const [name, raw] of Object.entries(row.fields ?? {})) {
    const target = byName.get(name);
    const value = cleanValue(raw);
    if (!target || !value || isSecret(name)) continue;
    if (target.to === "license") license ??= value.slice(0, 40);
    else if (target.to === "custom") {
      if (target.key === "agent_title") agentTitle = value;
      values.push({ key: target.key, label: target.label, kind: target.kind, value: value.slice(0, target.kind === "long_text" ? 20_000 : 2_000) });
    }
  }
  return { license, agentTitle, values };
}

export type ImportedPerson = { personId: string; created: boolean; matched: boolean; joinedBoard: boolean; stage: string };

/**
 * Creates the person (or finds the one Spiral OS already has, by email then phone) and brings
 * their HighLevel record across: details (never overwriting a field the team changed by hand),
 * tags, custom fields, and the "Brought over from HighLevel" history line. A person already on
 * the board keeps their stage, except that becoming an agent in HighLevel moves them to Signed.
 */
export async function upsertImportedPerson(
  tx: Tx,
  row: ArchiveRow,
  ctx: { ref: Ref; team: Team; placement: Placement; facts: Facts },
): Promise<ImportedPerson> {
  const email = row.email;
  const phone = row.phone ? toStoredPhone(row.phone) : null;
  const { license, agentTitle, values } = personFields(row, ctx.ref);
  const plan = planFrom(row.tags, agentTitle, ctx.facts.forms ?? []);
  const state = stateOf(row.state);
  const assigned = row.assigned_user ? (ctx.team.profileOf.get(row.assigned_user) ?? null) : null;
  const p = ctx.placement;

  let person: { id: string; stage: string; origin: string; edited_fields: string[]; fields: Record<string, unknown> } | undefined;
  if (row.person_id) {
    [person] = await tx.query("select id, stage, origin, edited_fields, fields from spiral.people where id = $1 for update", [row.person_id]);
  }
  let created = false;
  let matched = false;
  if (!person) {
    // Nothing unique stops a text from this number (which takes this lock in personForPhone) from
    // adding the same person at the same moment, whether this contact has an email or not.
    const e164 = phone ? toE164(phone) : null;
    if (e164) await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`phone:${e164}`]);
    const found = await findPerson(tx, { email, phone });
    if (found) {
      [person] = await tx.query("select id, stage, origin, edited_fields, fields from spiral.people where id = $1 for update", [found.id]);
      matched = true;
    }
  }
  if (!person) {
    const [ins] = await tx.query<{ id: string }>(
      `insert into spiral.people as people
         (full_name, email, phone, license_number, state, plan, kind, stage, stage_changed_at, first_seen_at, source, source_detail, origin,
          assigned_to, first_contacted_at, last_contacted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now(), coalesce($9::timestamptz, now()), 'unknown', $10, 'highlevel', $11, $12, $13)
       on conflict (lower(email)) where email is not null do nothing
       returning id`,
      [
        row.full_name,
        email,
        phone,
        license,
        state,
        plan,
        p.kind,
        p.stage,
        row.date_added ? new Date(row.date_added).toISOString() : null,
        row.source ? `HighLevel: ${row.source}`.slice(0, 200) : "HighLevel",
        assigned,
        ctx.facts.firstOut ?? null,
        ctx.facts.lastOut ?? null,
      ],
    );
    if (ins) {
      created = true;
      person = { id: ins.id, stage: p.stage, origin: "highlevel", edited_fields: [], fields: {} };
    } else {
      const again = await findPerson(tx, { email, phone });
      if (!again) throw new Error("A person with this email exists but couldn't be read back.");
      [person] = await tx.query("select id, stage, origin, edited_fields, fields from spiral.people where id = $1 for update", [again.id]);
      matched = true;
    }
  }
  const id = person!.id;
  let joinedBoard = false;
  let stage = person!.stage;

  if (!created) {
    const edited = new Set(person!.edited_fields ?? []);
    const set: string[] = ["updated_at = now()"];
    const params: unknown[] = [id];
    const assign = (sql: string, v: unknown) => {
      params.push(v);
      set.push(sql.split("$v").join(`$${params.length}`));
    };
    // Fill blanks only (and never a field the team changed by hand).
    const fill = (col: string, v: string | null) => v && !edited.has(col) && assign(`${col} = coalesce(${col}, $v)`, v);
    // A "name" with no letters in it (a phone number HighLevel used as the name) isn't one: it
    // gives way to HighLevel's real name, or goes.
    if (!edited.has("full_name")) {
      const current = "case when full_name ~ '[[:alpha:]]' then full_name end";
      if (row.full_name) assign(`full_name = coalesce(${current}, $v)`, row.full_name);
      else set.push(`full_name = ${current}`);
    }
    // An email someone else in Spiral OS already has stays theirs (one record per person).
    if (email && !edited.has("email"))
      assign("email = coalesce(email, case when not exists (select 1 from spiral.people o where lower(o.email) = lower($v) and o.id <> $1) then $v end)", email);
    fill("phone", phone);
    fill("license_number", license);
    fill("state", state);
    fill("plan", plan);
    if (ctx.facts.firstOut) assign("first_contacted_at = least(coalesce(first_contacted_at, $v::timestamptz), $v::timestamptz)", ctx.facts.firstOut);
    if (ctx.facts.lastOut) assign("last_contacted_at = greatest(coalesce(last_contacted_at, $v::timestamptz), $v::timestamptz)", ctx.facts.lastOut);
    if (row.date_added) assign("first_seen_at = least(first_seen_at, $v::timestamptz)", new Date(row.date_added).toISOString());
    if (person!.origin === "lead_sheet") {
      // Known only from the old lead sheet: they join the board from HighLevel's record.
      assign("origin = $v", "highlevel");
      assign("stage = $v", p.stage);
      assign("kind = $v", p.kind);
      set.push("stage_changed_at = now()");
      joinedBoard = true;
      stage = p.stage;
    } else if (
      p.stage === "signed" &&
      person!.stage !== "signed" &&
      // Someone moved them out of Signed by hand: HighLevel's old signal never puts them back.
      !(await tx.query("select 1 from spiral.lead_events where person_id = $1 and kind = 'stage' and data->>'from' = 'signed' and actor_id is not null limit 1", [id]))[0]
    ) {
      assign("stage = $v", "signed");
      assign("kind = $v", "agent");
      set.push("stage_changed_at = now()");
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'stage', $2::jsonb)", [
        id,
        JSON.stringify({ from: person!.stage, to: "signed", reason: "highlevel", why: p.why }),
      ]);
      stage = "signed";
    }
    await tx.query(`update spiral.people set ${set.join(", ")} where id = $1`, params);
  }

  // Custom fields: HighLevel's latest value, except where the team set one by hand.
  if (values.length) {
    const keys = await ensureFieldDefs(tx, values);
    const edited = new Set(created ? [] : (person!.edited_fields ?? []));
    const patch: Record<string, string> = {};
    for (const v of values) {
      const key = keys.get(v.key)!;
      if (!edited.has(`fields.${key}`)) patch[key] = v.value;
    }
    if (Object.keys(patch).length) await tx.query("update spiral.people set fields = fields || $2::jsonb where id = $1", [id, JSON.stringify(patch)]);
  }

  // Tags, as HighLevel has them, adding only the ones HighLevel added since the last read
  // (`tags_applied`): a tag the team took off here stays off until HighLevel adds it again.
  const all = [...new Set(row.tags.map((t) => t.trim().slice(0, 60).trim()).filter(Boolean))];
  const before = row.tags_applied ? new Set(row.tags_applied) : null;
  const tags = before ? all.filter((t) => !before.has(t.toLowerCase())) : all;
  const now = [...new Set(all.map((t) => t.toLowerCase()))].sort();
  if (!before || now.length !== before.size || now.some((t) => !before.has(t)))
    await tx.query("update spiral.highlevel_contacts set tags_applied = $2::text[] where contact_id = $1", [row.contact_id, now]);
  if (tags.length) {
    await tx.query(
      `insert into spiral.tags (name) select t from unnest($1::text[]) as t
        where not exists (select 1 from spiral.tags x where lower(x.name) = lower(t))
       on conflict do nothing`,
      [tags],
    );
    await tx.query(
      `insert into spiral.person_tags (person_id, tag_id, added_by)
       select $1, x.id, null from spiral.tags x where lower(x.name) = any($2::text[])
       on conflict do nothing`,
      [id, tags.map((t) => t.toLowerCase())],
    );
  }

  if (created || matched || joinedBoard) {
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'imported', $2::jsonb)", [
      id,
      JSON.stringify({
        contactId: row.contact_id,
        addedAt: row.date_added ? new Date(row.date_added).toISOString() : null,
        stage: created || joinedBoard ? p.stage : null,
        why: created || joinedBoard ? p.why : null,
        matched: matched && !joinedBoard,
        reasons: row.reasons,
      }),
    ]);
  }
  await tx.query(
    "update spiral.highlevel_contacts set person_id = $2, imported_at = coalesce(imported_at, now()), synced_at = now(), facts = $3::jsonb where contact_id = $1",
    [row.contact_id, id, JSON.stringify(ctx.facts)],
  );
  return { personId: id, created, matched: matched && !joinedBoard, joinedBoard, stage };
}

// ---------------------------------------------------------------------------------------------
// Notes, messages, appointments, forms

const noteText = (body: string) => (/<[a-z][\s\S]*>/i.test(body) ? htmlToText(body) : body).replace(/\r\n?/g, "\n").trim();

export async function saveNotes(tx: Tx, personId: string, notes: HlNote[], team: Team): Promise<number> {
  let n = 0;
  for (const note of notes) {
    const body = noteText(note.body ?? "").slice(0, 100_000);
    if (!body || !note.id) continue;
    const rows = await tx.query(
      `insert into spiral.lead_notes (person_id, body, author_id, author_name, source, external_id, created_at, updated_at)
       values ($1, $2, $3, $4, 'highlevel', $5, coalesce($6::timestamptz, now()), coalesce($6::timestamptz, now()))
       on conflict (source, external_id) where external_id is not null do update set body = excluded.body
         -- HighLevel's edit comes across, unless the note was edited or deleted in Spiral OS since.
         where spiral.lead_notes.body is distinct from excluded.body and spiral.lead_notes.updated_at = spiral.lead_notes.created_at
           and spiral.lead_notes.deleted_at is null
       returning (xmax = 0) as inserted`,
      [personId, body, note.userId ? (team.profileOf.get(note.userId) ?? null) : null, note.userId ? (team.nameOf.get(note.userId) ?? null) : null, note.id, note.dateAdded ?? null],
    );
    if (rows.length) n++;
  }
  return n;
}

/**
 * Copies messages for one person. Each is stored once (HighLevel's message id is unique); incoming
 * ones arrive read. Returns the new ones (with their Spiral OS id, for attachments).
 */
export async function saveMessages(tx: Tx, personId: string, msgs: ImportedMessage[], team: Team): Promise<{ id: string; m: ImportedMessage }[]> {
  if (!msgs.length) return [];
  const rows = msgs.map((m) => ({
    provider_id: m.providerId,
    channel: m.channel,
    direction: m.direction,
    status: m.status,
    purpose: m.purpose,
    provider_status: m.providerStatus,
    from_address: m.fromAddress,
    to_address: m.toAddress,
    from_name: m.direction === "out" && m.hlUserId && !team.profileOf.has(m.hlUserId) ? (team.nameOf.get(m.hlUserId) ?? m.fromName) : m.fromName,
    subject: m.subject,
    body_text: m.bodyText,
    body_html: m.bodyHtml,
    snippet: m.snippet,
    sender_id: m.direction === "out" && m.hlUserId ? (team.profileOf.get(m.hlUserId) ?? null) : null,
    at: m.at.toISOString(),
    is_auto_reply: m.isAutoReply,
    error: m.status === "failed" ? (m.providerStatus === "opt_out" ? "They had opted out in HighLevel." : "HighLevel couldn't deliver it.") : null,
    call_seconds: m.callSeconds,
    call_result: m.callResult,
  }));
  const inserted = await tx.query<{ id: string; provider_id: string; inserted: boolean }>(
    `insert into spiral.messages
       (person_id, channel, direction, status, purpose, provider, provider_id, provider_status, from_address, to_address, from_name, subject,
        body_text, body_html, snippet, sender_id, quiet_hours, send_after, created_at, updated_at, sent_at, delivered_at, read_at,
        is_auto_reply, error, call_seconds, call_result, imported_at)
     select $1, r.channel, r.direction, r.status, r.purpose, 'highlevel', r.provider_id, r.provider_status, r.from_address, r.to_address,
            r.from_name, r.subject, r.body_text, r.body_html, r.snippet, r.sender_id, 'ignore', r.at, r.at, now(),
            case when r.direction = 'out' then r.at end, case when r.status = 'delivered' then r.at end,
            case when r.direction = 'in' then now() end, r.is_auto_reply, r.error, r.call_seconds, r.call_result, now()
       from jsonb_to_recordset($2::jsonb) as r(provider_id text, channel text, direction text, status text, purpose text, provider_status text,
            from_address text, to_address text, from_name text, subject text, body_text text, body_html text, snippet text, sender_id uuid,
            at timestamptz, is_auto_reply boolean, error text, call_seconds integer, call_result text)
     on conflict (provider, provider_id) where provider_id is not null do update set
       -- Read again from HighLevel: a later delivery report, or the text read more cleanly.
       status = excluded.status, provider_status = excluded.provider_status, body_text = excluded.body_text, snippet = excluded.snippet,
       delivered_at = coalesce(spiral.messages.delivered_at, excluded.delivered_at), error = excluded.error, updated_at = now()
       where spiral.messages.provider = 'highlevel'
         and (spiral.messages.status, spiral.messages.provider_status, spiral.messages.body_text, spiral.messages.snippet)
             is distinct from (excluded.status, excluded.provider_status, excluded.body_text, excluded.snippet)
     returning id, provider_id, (xmax = 0) as inserted`,
    [personId, JSON.stringify(rows)],
  );
  const byProvider = new Map(msgs.map((m) => [m.providerId, m]));
  return inserted.filter((r) => r.inserted).map((r) => ({ id: r.id, m: byProvider.get(r.provider_id)! }));
}

export type CopiedFile = { id: string; storage_path: string; filename: string; content_type: string | null; size_bytes: number | null };

/** Puts a copied file where a form answer or a message points at it (doing it again changes nothing). */
export async function attachCopied(tx: Tx, url: string, file: CopiedFile, target: { type: string; id: string }) {
  if (target.type === "submission") {
    await tx.query(
      `update spiral.highlevel_submissions set answers = (
         select coalesce(jsonb_agg(case when a->'file'->>'url' = $2
                then jsonb_build_object('label', a->>'label', 'file', jsonb_build_object('id', $3::text, 'name', a->'file'->>'name')) else a end), '[]'::jsonb)
           from jsonb_array_elements(answers) as a)
        where id = $1 and exists (select 1 from jsonb_array_elements(answers) as a where a->'file'->>'url' = $2)`,
      [target.id, url, file.id],
    );
  } else {
    await tx.query(
      `insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path)
       select $1, $2, $3, $4, $5 where exists (select 1 from spiral.messages where id = $1)
          and not exists (select 1 from spiral.message_attachments where message_id = $1 and storage_path = $5)`,
      [target.id, file.filename, file.content_type, file.size_bytes, file.storage_path],
    );
  }
}

/**
 * Files a message or form points at, queued to be copied (once each address), and every place that
 * carries it (`highlevel_file_targets`: one flyer texted to many leads goes on each of their
 * messages). A file already copied is attached here and now.
 */
export async function queueFiles(tx: Tx, personId: string | null, items: { url: string; target: { type: "submission" | "message"; id: string; label: string } }[]) {
  for (const it of items) {
    await tx.query(
      "insert into spiral.highlevel_file_queue (url, person_id, target) values ($1, $2, $3::jsonb) on conflict (url) do nothing",
      [it.url, personId, JSON.stringify(it.target)],
    );
    await tx.query(
      "insert into spiral.highlevel_file_targets (url, target_type, target_id, label, person_id) values ($1, $2, $3, $4, $5) on conflict do nothing",
      [it.url, it.target.type, it.target.id, it.target.label, personId],
    );
    const [copied] = await tx.query<CopiedFile>(
      `select f.id, f.storage_path, f.filename, f.content_type, f.size_bytes
         from spiral.highlevel_file_queue q join spiral.files f on f.id = q.file_id where q.url = $1`,
      [it.url],
    );
    if (copied) await attachCopied(tx, it.url, copied, it.target);
  }
}

/**
 * Queues the files these messages carry (texted pictures, email attachments, a call's recording,
 * read through HighLevel's API), whether the message was copied just now or before: a file that
 * failed earlier, or a rule that changed, gets its chance on the next read. Once per file.
 */
export async function queueMessageFiles(tx: Tx, personId: string, msgs: ImportedMessage[], locationId: string) {
  const wanted = msgs.filter((m) => m.attachments.length || m.recorded);
  if (!wanted.length) return;
  const ids = new Map(
    (
      await tx.query<{ id: string; provider_id: string }>("select id, provider_id from spiral.messages where provider = 'highlevel' and provider_id = any($1::text[])", [
        wanted.map((m) => m.providerId),
      ])
    ).map((r) => [r.provider_id, r.id]),
  );
  await queueFiles(
    tx,
    personId,
    wanted.flatMap((m) => {
      const id = ids.get(m.providerId);
      if (!id) return [];
      return [
        ...m.attachments.map((url) => ({ url, target: { type: "message" as const, id, label: m.channel === "email" ? "Email attachment" : "Picture" } })),
        ...(m.recorded ? [{ url: recordingUrl(locationId, m.providerId), target: { type: "message" as const, id, label: "Call recording" } }] : []),
      ];
    }),
  );
}

/**
 * Marks imported conversations done, so HighLevel's history never shows up as "Needs reply": up to
 * the newest message copied over that was theirs or a person's (an automated drip answers nothing),
 * and never past a reply Spiral OS itself read that nobody has answered yet.
 */
export async function settleConversations(tx: Tx, personIds: string[]) {
  if (!personIds.length) return;
  await tx.query(
    `insert into spiral.conversation_state (person_id, done_at)
     select m.person_id, least(max(m.created_at), coalesce(min(w.at) - interval '1 millisecond', 'infinity'::timestamptz))
       from spiral.messages m
       left join lateral (
         select x.created_at as at from spiral.messages x
          where x.person_id = m.person_id and x.imported_at is null and x.direction = 'in' and not x.is_auto_reply
            and x.channel in ('email', 'sms', 'call')
            and x.created_at > coalesce((select cs.done_at from spiral.conversation_state cs where cs.person_id = m.person_id), '-infinity'::timestamptz)
          order by x.created_at limit 1
       ) w on true
      where m.person_id = any($1::uuid[]) and m.imported_at is not null
      group by m.person_id
     on conflict (person_id) do update set done_at = greatest(spiral.conversation_state.done_at, excluded.done_at)`,
    [personIds],
  );
}

/**
 * A message the team sent from HighLevel to someone already on the board counts as contact, the
 * way a message sent from Spiral OS does: first contact, and New moves to Contacted.
 */
export async function countImportedContact(tx: Tx, personId: string, at: Date) {
  const [p] = await tx.query<{ stage: string }>(
    `update spiral.people set first_contacted_at = least(coalesce(first_contacted_at, $2::timestamptz), $2::timestamptz),
            last_contacted_at = greatest(coalesce(last_contacted_at, $2::timestamptz), $2::timestamptz), updated_at = now()
      where id = $1 returning stage`,
    [personId, at.toISOString()],
  );
  if (p?.stage === "new") {
    await tx.query("update spiral.people set stage = 'contacted', stage_changed_at = now() where id = $1", [personId]);
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'stage', $2::jsonb)", [
      personId,
      JSON.stringify({ from: "new", to: "contacted", reason: "highlevel_message" }),
    ]);
  }
}

export type AppointmentInput = {
  externalId: string;
  personId: string;
  calendar: string | null;
  title: string | null;
  startsAt: Date;
  endsAt: Date | null;
  status: string;
  location: string | null;
  notes: string | null;
};

export async function saveAppointment(tx: Tx, a: AppointmentInput): Promise<boolean> {
  const rows = await tx.query(
    `insert into spiral.appointments (person_id, source, external_id, calendar, title, starts_at, ends_at, status, location, notes)
     values ($1, 'highlevel', $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (source, external_id) do update set person_id = excluded.person_id, calendar = excluded.calendar, title = excluded.title,
       starts_at = excluded.starts_at, ends_at = excluded.ends_at, status = excluded.status, location = excluded.location,
       notes = excluded.notes, updated_at = now()
       where (spiral.appointments.person_id, spiral.appointments.title, spiral.appointments.starts_at, spiral.appointments.ends_at,
              spiral.appointments.status, spiral.appointments.location, spiral.appointments.notes)
             is distinct from (excluded.person_id, excluded.title, excluded.starts_at, excluded.ends_at, excluded.status, excluded.location, excluded.notes)
     returning id`,
    [a.personId, a.externalId, a.calendar, a.title, a.startsAt.toISOString(), a.endsAt?.toISOString() ?? null, a.status, a.location, a.notes],
  );
  return rows.length > 0;
}

/** Form keys that are HighLevel's own bookkeeping, not answers. */
const FORM_INTERNAL = new Set([
  "formId",
  "location_id",
  "eventData",
  "Timezone",
  "fieldsOriSequance",
  "submissionId",
  "signatureHash",
  "ip",
  "sessionId",
  "submissionCurrency",
  "contactId",
  "fingerprint",
]);
const STANDARD_LABELS: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  full_name: "Name",
  name: "Name",
  email: "Email",
  phone: "Phone",
  terms_and_conditions: "Terms and conditions",
  address: "Address",
  city: "City",
  state: "State",
  postal_code: "ZIP code",
  website: "Website",
  company_name: "Company",
};

export type Answer = { label: string; value?: string; file?: { id?: string; url?: string; name: string } };

/** A form's answers in order, as label and value. Never a password; uploads become file references. */
export function submissionAnswers(s: HlSubmission, ref: Ref, copied: Map<string, string>): { answers: Answer[]; files: { url: string; label: string; name: string }[] } {
  const answers: Answer[] = [];
  const files: { url: string; label: string; name: string }[] = [];
  for (const [key, raw] of Object.entries(s.others ?? {})) {
    if (FORM_INTERNAL.has(key) || key.startsWith("__")) continue;
    const field = ref.fields[key];
    const label = field?.name ?? STANDARD_LABELS[key] ?? key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    if (isSecret(key) || isSecret(label) || field?.target.to === "skip") continue;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      // An upload: { <uuid>: { meta: { originalname, mimetype, size }, url, documentId } }
      for (const v of Object.values(raw as Record<string, unknown>)) {
        const f = v as { url?: string; meta?: { originalname?: string } };
        if (typeof f?.url !== "string" || !/^https:\/\//.test(f.url)) continue;
        const name = (f.meta?.originalname ?? "file").slice(0, 200);
        const id = copied.get(f.url);
        answers.push({ label, file: id ? { id, name } : { url: f.url, name } });
        if (!id) files.push({ url: f.url, label, name });
      }
      continue;
    }
    const value = cleanValue(raw);
    if (value) answers.push({ label, value: value.slice(0, 20_000) });
  }
  return { answers, files };
}

export async function saveSubmission(tx: Tx, s: HlSubmission, personId: string, ref: Ref): Promise<boolean> {
  if (!s.id || !s.createdAt) return false;
  const urls = Object.values(s.others ?? {})
    .flatMap((v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.values(v as Record<string, { url?: string }>) : []))
    .map((f) => f?.url)
    .filter((u): u is string => typeof u === "string");
  const copied = new Map(
    urls.length
      ? (await tx.query<{ url: string; file_id: string }>("select url, file_id from spiral.highlevel_file_queue where url = any($1::text[]) and file_id is not null", [urls])).map((r) => [
          r.url,
          r.file_id,
        ])
      : [],
  );
  const { answers, files } = submissionAnswers(s, ref, copied);
  const formName = (s.formId && ref.forms[s.formId]) || null;
  const rows = await tx.query(
    `insert into spiral.highlevel_submissions (id, person_id, contact_id, form_id, form_name, submitted_at, answers)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)
     on conflict (id) do update set person_id = excluded.person_id, form_name = excluded.form_name, answers = excluded.answers
       where (spiral.highlevel_submissions.person_id, spiral.highlevel_submissions.answers) is distinct from (excluded.person_id, excluded.answers)
     returning id`,
    [s.id, personId, s.contactId ?? null, s.formId ?? null, formName?.trim() ?? null, s.createdAt, JSON.stringify(answers)],
  );
  await queueFiles(
    tx,
    personId,
    files.map((f) => ({ url: f.url, target: { type: "submission" as const, id: s.id, label: f.label } })),
  );
  return rows.length > 0;
}
