/**
 * Custom fields: what a lead record holds beyond its own columns (HighLevel's bio, social links,
 * "How can we help you?"). Defined once in Settings (spiral.custom_fields), kept per lead in
 * people.fields (key -> value). A value set by hand is listed in edited_fields as "fields.<key>",
 * so an import never overwrites it, and every change leaves a history line.
 */
import type { Db } from "@/lib/db/types";
import type { ActionResult } from "./types";

type Tx = Pick<Db, "query">;

export type FieldKind = "text" | "long_text" | "url" | "date" | "number" | "select";
export const FIELD_KINDS: { key: FieldKind; label: string }[] = [
  { key: "text", label: "Short text" },
  { key: "long_text", label: "Long text" },
  { key: "url", label: "Link" },
  { key: "date", label: "Date" },
  { key: "number", label: "Number" },
  { key: "select", label: "A choice from a list" },
];

export type FieldDef = { key: string; label: string; kind: FieldKind; options: string[]; position: number; archived: boolean; /** Leads with a value (listFieldDefs with `used`). */ used?: number };
export type LeadField = FieldDef & { value: string | null };

const ON_BOARD = "removed_at is null and origin <> 'lead_sheet'";

export async function listFieldDefs(db: Tx, opts: { archived?: boolean; used?: boolean } = {}): Promise<FieldDef[]> {
  const rows = await db.query<{ key: string; label: string; kind: FieldKind; options: string[]; position: number; archived_at: Date | null; used: number | null }>(
    `select c.key, c.label, c.kind, c.options, c.position, c.archived_at,
            ${opts.used ? `(select count(*)::int from spiral.people p where p.removed_at is null and p.origin <> 'lead_sheet' and coalesce(p.fields->>c.key, '') <> '')` : "null"} as used
       from spiral.custom_fields c
      ${opts.archived ? "" : "where c.archived_at is null"} order by c.position, lower(c.label)`,
  );
  return rows.map((r) => ({
    key: r.key,
    label: r.label,
    kind: r.kind,
    options: r.options,
    position: r.position,
    archived: Boolean(r.archived_at),
    ...(r.used === null ? {} : { used: r.used }),
  }));
}

/** A key from a label: "Agent LinkedIn" -> "agent_linkedin" (made unique with _2, _3 when needed). */
export function keyFor(label: string, taken: Set<string>): string {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "f_$1")
      .slice(0, 36) || "field";
  let key = /^[a-z]/.test(base) ? base : `f_${base}`;
  for (let n = 2; taken.has(key); n++) key = `${base.slice(0, 36)}_${n}`;
  return key;
}

const cleanOptions = (options: string[]) => [...new Set(options.map((o) => o.trim()).filter(Boolean))].slice(0, 50);

export async function createFieldDef(db: Db, input: { label: string; kind: FieldKind; options: string[] }): Promise<ActionResult<{ key: string }>> {
  const label = input.label.trim().replace(/\s+/g, " ");
  if (!label) return { ok: false, error: "Name the field." };
  const options = cleanOptions(input.options);
  if (input.kind === "select" && options.length < 2) return { ok: false, error: "Give the list at least two choices." };
  return db.transaction(async (tx) => {
    const [clash] = await tx.query("select 1 from spiral.custom_fields where lower(label) = lower($1) and archived_at is null", [label]);
    if (clash) return { ok: false, error: `There's already a field called “${label}”.` };
    const taken = new Set((await tx.query<{ key: string }>("select key from spiral.custom_fields")).map((r) => r.key));
    const key = keyFor(label, taken);
    const [{ next }] = await tx.query<{ next: number }>("select coalesce(max(position), 0) + 1 as next from spiral.custom_fields");
    await tx.query("insert into spiral.custom_fields (key, label, kind, options, position) values ($1, $2, $3, $4, $5)", [
      key,
      label,
      input.kind,
      input.kind === "select" ? options : [],
      next,
    ]);
    return { ok: true, key };
  });
}

/** Renaming a field or changing its choices keeps every lead's value (a removed choice stays where it's used). */
export async function updateFieldDef(db: Db, input: { key: string; label: string; options: string[] }): Promise<ActionResult> {
  const label = input.label.trim().replace(/\s+/g, " ");
  if (!label) return { ok: false, error: "Name the field." };
  return db.transaction(async (tx) => {
    const [def] = await tx.query<{ kind: FieldKind }>("select kind from spiral.custom_fields where key = $1 and archived_at is null for update", [input.key]);
    if (!def) return { ok: false, error: "That field was deleted. Refresh to see the latest." };
    const [clash] = await tx.query("select 1 from spiral.custom_fields where lower(label) = lower($1) and archived_at is null and key <> $2", [label, input.key]);
    if (clash) return { ok: false, error: `There's already a field called “${label}”.` };
    const options = cleanOptions(input.options);
    if (def.kind === "select" && options.length < 2) return { ok: false, error: "Give the list at least two choices." };
    await tx.query("update spiral.custom_fields set label = $2, options = $3 where key = $1", [input.key, label, def.kind === "select" ? options : []]);
    return { ok: true };
  });
}

/** Hidden from every lead, but nothing is deleted: the values stay, and it can come back. */
export async function archiveFieldDef(db: Db, input: { key: string }): Promise<ActionResult> {
  await db.query("update spiral.custom_fields set archived_at = now() where key = $1 and archived_at is null", [input.key]);
  return { ok: true };
}

export async function restoreFieldDef(db: Db, input: { key: string }): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [def] = await tx.query<{ label: string }>("select label from spiral.custom_fields where key = $1 and archived_at is not null", [input.key]);
    if (!def) return { ok: true };
    const [clash] = await tx.query("select 1 from spiral.custom_fields where lower(label) = lower($1) and archived_at is null", [def.label]);
    if (clash) return { ok: false, error: `Another field is called “${def.label}” now. Rename it first.` };
    await tx.query("update spiral.custom_fields set archived_at = null where key = $1", [input.key]);
    return { ok: true };
  });
}

/** A value as the field's kind requires, or the reason it isn't one. */
export function checkValue(def: Pick<FieldDef, "kind" | "options" | "label">, raw: string | null): { ok: true; value: string | null } | { ok: false; error: string } {
  const v = raw?.trim() ?? "";
  if (!v) return { ok: true, value: null };
  switch (def.kind) {
    case "text":
      return v.length > 500 ? { ok: false, error: "Keep it under 500 characters." } : { ok: true, value: v };
    case "long_text":
      return v.length > 5000 ? { ok: false, error: "Keep it under 5,000 characters." } : { ok: true, value: v };
    case "url": {
      const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
      try {
        const u = new URL(withScheme);
        if (!u.hostname.includes(".")) throw new Error("no host");
        return { ok: true, value: u.toString() };
      } catch {
        return { ok: false, error: "That link doesn't look right." };
      }
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
        ? { ok: true, value: v }
        : { ok: false, error: "Pick a date." };
    case "number": {
      const n = Number(v.replace(/,/g, ""));
      return Number.isFinite(n) ? { ok: true, value: String(n) } : { ok: false, error: "That isn't a number." };
    }
    case "select":
      return def.options.includes(v) ? { ok: true, value: v } : { ok: false, error: `Pick one of the choices for ${def.label}.` };
  }
}

/** Sets (or clears) one custom field on a lead, by hand: protected from imports, written to history. */
export async function setLeadField(db: Db, actorId: string, input: { id: string; key: string; value: string | null }): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [def] = await tx.query<{ label: string; kind: FieldKind; options: string[] }>(
      "select label, kind, options from spiral.custom_fields where key = $1 and archived_at is null",
      [input.key],
    );
    if (!def) return { ok: false, error: "That field was deleted. Refresh to see the latest." };
    const checked = checkValue(def, input.value);
    if (!checked.ok) return checked;
    const [p] = await tx.query<{ value: string | null }>(`select fields->>$2 as value from spiral.people where id = $1 and ${ON_BOARD} for update`, [input.id, input.key]);
    if (!p) return { ok: false, error: "This lead isn't on the board any more. Refresh to see the latest." };
    if ((p.value ?? null) === checked.value) return { ok: true };
    const marker = `fields.${input.key}`;
    await tx.query(
      `update spiral.people set
              fields = case when $3::text is null then fields - $2::text else jsonb_set(fields, array[$2::text], to_jsonb($3::text)) end,
              edited_fields = case when $4 = any(edited_fields) then edited_fields else array_append(edited_fields, $4) end,
              updated_at = now()
        where id = $1`,
      [input.id, input.key, checked.value, marker],
    );
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'field', $3::jsonb)", [
      input.id,
      actorId,
      JSON.stringify({ field: marker, label: def.label, from: p.value, to: checked.value }),
    ]);
    return { ok: true };
  });
}

/** A lead's custom fields, in Settings' order, with their values. */
export async function leadFields(db: Tx, personId: string): Promise<LeadField[]> {
  const [defs, [p]] = await Promise.all([
    listFieldDefs(db),
    db.query<{ fields: Record<string, unknown> }>("select fields from spiral.people where id = $1", [personId]),
  ]);
  return defs.map((d) => {
    const v = p?.fields?.[d.key];
    return { ...d, value: v === undefined || v === null ? null : String(v) };
  });
}
