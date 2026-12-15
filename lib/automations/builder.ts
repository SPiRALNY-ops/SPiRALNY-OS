/**
 * The builder's changes to automations. Edits go into a draft beside the published version (runs
 * keep following what's published, and a version is never changed once published); Publish makes
 * the draft the next version. Anyone on the team may draft; publishing is Marcel's and OpsLabs'
 * (checked in the actions). A library automation a person publishes is theirs from then on: the
 * code's library no longer updates it.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db } from "@/lib/db/types";
import { compile, EVENT_TYPES, type Definition, type EventType } from "./definition";
import { checkDefinition, setMode } from "./engine";
import { filesNeeded } from "./files";

type Tx = Pick<Db, "query">;
type Result = { ok: true } | { ok: false; error: string };

export const DraftSchema = z
  .object({
    name: z.string().trim().min(1, "Give it a name.").max(120),
    description: z.string().trim().max(600),
    folder: z.string().trim().max(60).nullable(),
    // Checked in full only on Publish: a draft may be half-written.
    definition: z.record(z.string(), z.unknown()),
  })
  .strict();
export type Draft = z.infer<typeof DraftSchema>;

/** A first step for a new automation, so it's never empty and can be tried at once. */
export function starterDefinition(event: EventType): Definition {
  const meeting = event.startsWith("appointment.");
  return {
    trigger: { event },
    exits: ["removed", "opted_out"],
    oncePerPerson: false,
    ...(meeting ? { subjectKey: "appointmentId" } : {}),
    steps: [
      {
        id: "email_1",
        type: "email",
        subject: "A note from SPiRALNY",
        body: "Hi {{first_name|there}},\n\nWrite your message here.\n\nWarmest regards,\nThe SPiRALNY team",
        maxLateMinutes: 1440,
      },
    ],
  };
}

/** "Welcome for referrals" → "welcome_for_referrals_3f9a" (unique; the key never changes). */
export function keyFor(name: string): string {
  const base =
    name
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "a_$1")
      .slice(0, 48) || "automation";
  return `${/^[a-z]/.test(base) ? base : `a_${base}`}_${randomBytes(2).toString("hex")}`;
}

export async function createAutomation(db: Tx, input: { name: string; folder: string | null; event: string }, actorId: string): Promise<{ ok: true; key: string } | { ok: false; error: string }> {
  const name = input.name.trim().slice(0, 120);
  if (!name) return { ok: false, error: "Give it a name." };
  if (!(EVENT_TYPES as readonly string[]).includes(input.event)) return { ok: false, error: "Choose what starts it." };
  const key = keyFor(name);
  const draft: Draft = { name, description: "", folder: input.folder?.trim() || null, definition: starterDefinition(input.event as EventType) };
  await db.query(
    `insert into spiral.automations (key, name, description, folder, source, mode, draft, draft_updated_at, draft_updated_by, created_by)
     values ($1, $2, '', $3, 'custom', 'off', $4::jsonb, now(), $5, $5)`,
    [key, name, draft.folder, JSON.stringify(draft), actorId],
  );
  return { ok: true, key };
}

export async function saveDraft(db: Tx, key: string, input: unknown, actorId: string): Promise<Result> {
  const parsed = DraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "The draft couldn't be read." };
  if (JSON.stringify(parsed.data).length > 200_000) return { ok: false, error: "That's too large to save." };
  const rows = await db.query("update spiral.automations set draft = $2::jsonb, draft_updated_at = now(), draft_updated_by = $3 where key = $1 and archived_at is null returning id", [
    key,
    JSON.stringify(parsed.data),
    actorId,
  ]);
  return rows.length ? { ok: true } : { ok: false, error: "That automation doesn't exist." };
}

export async function discardDraft(db: Tx, key: string): Promise<Result> {
  const [a] = await db.query<{ has_version: boolean }>(
    "select exists (select 1 from spiral.automation_versions v where v.automation_id = a.id) as has_version from spiral.automations a where key = $1",
    [key],
  );
  if (!a) return { ok: false, error: "That automation doesn't exist." };
  if (!a.has_version) return { ok: false, error: "It has never been published, so the draft is all there is. Archive it instead." };
  await db.query("update spiral.automations set draft = null, draft_updated_at = null, draft_updated_by = null where key = $1", [key]);
  return { ok: true };
}

/** The draft becomes the next version (checked in full first). Runs already going keep theirs. */
export async function publishDraft(db: Db, key: string, actorId: string): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
  return db.transaction(async (tx) => {
    const [a] = await tx.query<{ id: string; draft: Draft | null; source: string; mode: string }>(
      "select id, draft, source, mode from spiral.automations where key = $1 and archived_at is null for update",
      [key],
    );
    if (!a) return { ok: false, error: "That automation doesn't exist." };
    if (!a.draft) return { ok: false, error: "There are no changes to publish." };
    const checked = checkDefinition(a.draft.definition);
    if (!checked.ok) return { ok: false, error: checked.error };
    // Live (Test or On), its emails' files must be there before the version that carries them is.
    if (a.mode !== "off") {
      const needed = await filesNeeded(tx, key, checked.definition);
      if (needed.length) return { ok: false, error: needed.join(" ") };
    }
    const [latest] = await tx.query<{ number: number }>("select number from spiral.automation_versions where automation_id = $1 order by number desc limit 1", [a.id]);
    const number = (latest?.number ?? 0) + 1;
    await tx.query("insert into spiral.automation_versions (automation_id, number, definition, program, published_by) values ($1, $2, $3::jsonb, $4::jsonb, $5)", [
      a.id,
      number,
      JSON.stringify(checked.definition),
      JSON.stringify(compile(checked.definition.steps)),
      actorId,
    ]);
    await tx.query(
      `update spiral.automations set name = $2, description = $3, folder = $4, draft = null, draft_updated_at = null, draft_updated_by = null,
              customized_at = case when source = 'library' then coalesce(customized_at, now()) else customized_at end, updated_at = now()
        where id = $1`,
      [a.id, a.draft.name, a.draft.description, a.draft.folder],
    );
    return { ok: true, version: number };
  });
}

/** Only automations made here can be archived (the library's can be switched Off). Its runs end. */
export async function archiveAutomation(db: Db, key: string, actorId: string): Promise<Result> {
  const [a] = await db.query<{ source: string }>("select source from spiral.automations where key = $1 and archived_at is null", [key]);
  if (!a) return { ok: false, error: "That automation doesn't exist." };
  if (a.source !== "custom") return { ok: false, error: "Automations from the library can be switched Off, not archived." };
  const off = await setMode(db, key, "off", actorId);
  if (!off.ok) return off;
  // Only while it's still Off: someone switching it on between the two would otherwise leave it running unlisted.
  const done = await db.query("update spiral.automations set archived_at = now() where key = $1 and mode = 'off' and archived_at is null returning id", [key]);
  if (!done.length) return { ok: false, error: "Someone switched it on just now, so it wasn't archived. Switch it off and try again." };
  return { ok: true };
}
