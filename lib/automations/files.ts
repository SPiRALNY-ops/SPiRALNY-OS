/**
 * The files automations' emails carry, kept (spiral.automation_files → spiral.files → storage).
 * A definition names each file by a key; the upload is kept here, apart from the definition, so a
 * library automation keeps following the code and a replaced file goes with every email from then
 * on. A replaced file's bytes stay: emails already queued or sent point at them.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Db } from "@/lib/db/types";
import type { Storage } from "@/lib/storage";
import { fileKey as storageKey } from "@/lib/storage";
import { attachmentName, fileProblems, isPdf, MAX_EMAIL_FILES_BYTES, MAX_FILE_BYTES, sizeWords, emailsWithFiles, type AutomationFile } from "./attachments";
import type { Definition } from "./definition";

type Tx = Pick<Db, "query">;

const iso = (v: Date | string) => new Date(v).toISOString();

/** The files uploaded for an automation, by key (with who uploaded each, by first name). */
export async function automationFiles(db: Tx, key: string): Promise<AutomationFile[]> {
  const rows = await db.query<{ key: string; filename: string; size_bytes: number; updated_at: Date | string; who: string | null }>(
    `select f.key, s.filename, s.size_bytes, f.updated_at, coalesce(nullif(split_part(btrim(u.full_name), ' ', 1), ''), u.email) as who
       from spiral.automation_files f
       join spiral.automations a on a.id = f.automation_id
       join spiral.files s on s.id = f.file_id
       left join spiral.profiles u on u.user_id = f.updated_by
      where a.key = $1
      order by f.key`,
    [key],
  );
  return rows.map((r) => ({ key: r.key, filename: r.filename, sizeBytes: r.size_bytes, uploadedAt: iso(r.updated_at), uploadedBy: r.who }));
}

/** The uploaded files' sizes, by key. */
async function sizesFor(db: Tx, automationId: string): Promise<Map<string, number>> {
  const rows = await db.query<{ key: string; size_bytes: number }>(
    "select f.key, s.size_bytes from spiral.automation_files f join spiral.files s on s.id = f.file_id where f.automation_id = $1",
    [automationId],
  );
  return new Map(rows.map((r) => [r.key, r.size_bytes]));
}

/**
 * What stops this automation's newest version from sending its files (Test or On need none): a
 * file it attaches that isn't uploaded, or an email whose files are too large together.
 */
export async function filesNeeded(db: Tx, key: string, definition?: Definition): Promise<string[]> {
  const [a] = await db.query<{ id: string; definition: Definition | null }>(
    `select a.id, (select definition from spiral.automation_versions v where v.automation_id = a.id order by number desc limit 1) as definition
       from spiral.automations a where a.key = $1`,
    [key],
  );
  const d = definition ?? a?.definition;
  if (!a || !d) return [];
  return fileProblems(d, await sizesFor(db, a.id));
}

export type UploadResult = { ok: true; file: AutomationFile } | { ok: false; status: number; error: string };

/**
 * Keeps an uploaded PDF as an automation's file `slot` (new, or replacing the one before). The
 * definitions being edited and published say which emails carry it; none may go over the total.
 */
export async function uploadAutomationFile(
  db: Db,
  storage: Storage,
  input: { automationKey: string; slot: string; filename: string; bytes: Uint8Array; actorId: string },
): Promise<UploadResult> {
  const { bytes } = input;
  if (!bytes.byteLength) return { ok: false, status: 400, error: "That file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, status: 413, error: `That file is ${sizeWords(bytes.byteLength)}; a file can be at most ${sizeWords(MAX_FILE_BYTES)}.` };
  if (!isPdf(bytes)) return { ok: false, status: 415, error: "Only PDF files can be attached." };
  const [a] = await db.query<{ id: string; draft: { definition?: unknown } | null; published: unknown }>(
    `select a.id, a.draft, (select definition from spiral.automation_versions v where v.automation_id = a.id order by number desc limit 1) as published
       from spiral.automations a where a.key = $1 and a.archived_at is null`,
    [input.automationKey],
  );
  if (!a) return { ok: false, status: 404, error: "That automation doesn't exist." };

  // Every email that carries this file, in the draft and in what's published, must stay under the total.
  const sizes = await sizesFor(db, a.id);
  sizes.set(input.slot, bytes.byteLength);
  for (const d of [a.draft?.definition, a.published]) {
    const steps = (d as { steps?: unknown } | null)?.steps;
    if (!Array.isArray(steps)) continue;
    for (const e of emailsWithFiles(steps as Definition["steps"])) {
      if (!e.keys.includes(input.slot)) continue;
      const total = e.keys.reduce((n, k) => n + (sizes.get(k) ?? 0), 0);
      if (total > MAX_EMAIL_FILES_BYTES)
        return { ok: false, status: 413, error: `With this file, the email “${e.subject}” would carry ${sizeWords(total)} of files; an email can carry ${sizeWords(MAX_EMAIL_FILES_BYTES)}.` };
    }
  }

  const id = randomUUID();
  const path = storageKey(id);
  const filename = cleanFilename(input.filename);
  await storage.put(path, bytes, "application/pdf");
  try {
    await db.transaction(async (tx) => {
      await tx.query(
        `insert into spiral.files (id, storage_path, filename, content_type, size_bytes, sha256, source, label)
         values ($1, $2, $3, 'application/pdf', $4, $5, 'upload', 'An automation''s email attachment')`,
        [id, path, filename, bytes.byteLength, createHash("sha256").update(bytes).digest("hex")],
      );
      await tx.query(
        `insert into spiral.automation_files (automation_id, key, file_id, updated_by) values ($1, $2, $3, $4)
         on conflict (automation_id, key) do update set file_id = excluded.file_id, updated_by = excluded.updated_by, updated_at = now()`,
        [a.id, input.slot, id, input.actorId],
      );
    });
  } catch (error) {
    await storage.remove(path).catch(() => undefined);
    throw error;
  }
  const [file] = (await automationFiles(db, input.automationKey)).filter((f) => f.key === input.slot);
  return { ok: true, file };
}

/** The uploaded file of one slot, to open it. */
export async function automationFileFor(db: Tx, automationKey: string, slot: string): Promise<{ storage_path: string; filename: string; content_type: string } | null> {
  const [f] = await db.query<{ storage_path: string; filename: string; content_type: string }>(
    `select s.storage_path, s.filename, s.content_type from spiral.automation_files f
       join spiral.automations a on a.id = f.automation_id join spiral.files s on s.id = f.file_id
      where a.key = $1 and f.key = $2`,
    [automationKey, slot],
  );
  return f ?? null;
}

/**
 * The attachments for one email of a run, named as the automation names them. Throws (the step is
 * tried again, then fails, said in the run's history) when one isn't uploaded or they're too large.
 */
export async function emailAttachments(
  tx: Tx,
  automationId: string,
  definition: Pick<Definition, "files">,
  keys: string[],
): Promise<{ filename: string; contentType: string; sizeBytes: number; storagePath: string }[]> {
  if (!keys.length) return [];
  const rows = await tx.query<{ key: string; storage_path: string; content_type: string; size_bytes: number }>(
    `select f.key, s.storage_path, s.content_type, s.size_bytes from spiral.automation_files f join spiral.files s on s.id = f.file_id
      where f.automation_id = $1 and f.key = any($2::text[])`,
    [automationId, keys],
  );
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const label = (k: string) => definition.files?.find((f) => f.key === k)?.label ?? k;
  const out = keys.map((k) => {
    const r = byKey.get(k);
    if (!r) throw new Error(`The file “${label(k)}” hasn't been uploaded (the automation's Details, Files).`);
    return { filename: attachmentName(label(k)), contentType: r.content_type, sizeBytes: r.size_bytes, storagePath: r.storage_path };
  });
  const total = out.reduce((n, f) => n + f.sizeBytes, 0);
  if (total > MAX_EMAIL_FILES_BYTES) throw new Error(`Its files come to ${sizeWords(total)}; an email can carry ${sizeWords(MAX_EMAIL_FILES_BYTES)}.`);
  return out;
}

/** The name it was uploaded under, kept for the team (never a path, never control characters). */
function cleanFilename(name: string): string {
  const base = name.replace(/^.*[\\/]/, "").replace(/[\p{Cc}"<>|*?:]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 150);
  return /\.pdf$/i.test(base) ? base : `${base || "document"}.pdf`;
}

