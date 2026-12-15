/**
 * Files an automation's emails carry (a new agent's agreement and W-9): the rules both the browser
 * and the server use. Client-safe.
 *
 * Only PDFs: they're what the team sends, and a PDF can't carry a phone's location the way a photo
 * can. Small, because Gmail takes the whole email in one request (`raw`, base64url of a MIME message
 * whose files are base64 again, so a file grows to about 1.85 times its size on the way), and
 * Google's upload guide treats requests of "5 MB or less" as the small ones
 * (developers.google.com/workspace/gmail/api/guides/uploads). 2.5 MB of files stays under that.
 */
import type { Step } from "./definition";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_EMAIL_FILES_BYTES = 2.5 * 1024 * 1024;
export const ACCEPT = "application/pdf,.pdf";

/** A file as the builder shows it. */
export type AutomationFile = { key: string; filename: string; sizeBytes: number; uploadedAt: string; uploadedBy: string | null };

/**
 * Whether the bytes are a PDF: the header "%PDF-" opens the file (ISO 32000-1, 7.5.2); readers
 * accept it within the first 1,024 bytes, so this does too.
 */
export function isPdf(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/** "298 KB", "1.4 MB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** What the lead sees the file called: the name the team gave it ("Park Your License agreement and W-9.pdf"). */
export function attachmentName(label: string): string {
  const clean = label
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.pdf$/i, "")
    .slice(0, 100)
    .trim();
  return `${clean || "Document"}.pdf`;
}

/** A name for a new file from what it was called on the computer ("Park Your License – W9 (1).pdf" → "Park Your License – W9"). */
export function labelFromFilename(filename: string): string {
  const base = filename.replace(/^.*[\\/]/, "").replace(/\.pdf$/i, "").replace(/[_]+/g, " ").replace(/\s*\(\d+\)$/, "").replace(/\s+/g, " ").trim();
  return base.slice(0, 120) || "Document";
}

/** A key for a new file, from its name, that no other file of the automation has. */
export function fileKeyFor(label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    label
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 30)
      .replace(/_+$/, "") || "file";
  const start = /^[a-z]/.test(base) ? base : `file_${base}`.slice(0, 30);
  if (!used.has(start)) return start;
  for (let n = 2; ; n++) if (!used.has(`${start}_${n}`)) return `${start}_${n}`;
}

/** Each email that carries files, on any path: its id, subject and the keys it carries (a half-written draft too). */
export function emailsWithFiles(steps: Step[] | undefined, out: { id: string; subject: string; keys: string[] }[] = []) {
  for (const s of steps ?? []) {
    if (s?.type === "email" && Array.isArray(s.attachments) && s.attachments.length) out.push({ id: s.id, subject: s.subject, keys: s.attachments });
    if (s?.type === "if") {
      emailsWithFiles(s.then, out);
      emailsWithFiles(s.else ?? [], out);
    }
  }
  return out;
}

/**
 * What stops these steps from sending their files, in words: a file named but not uploaded, or an
 * email whose files together are too large. `sizes` = the uploaded files' sizes by key.
 */
export function fileProblems(d: { steps: Step[]; files?: { key: string; label: string }[] }, sizes: Map<string, number>): string[] {
  const label = (k: string) => d.files?.find((f) => f.key === k)?.label ?? k;
  const out: string[] = [];
  const missing = new Set<string>();
  for (const e of emailsWithFiles(d.steps)) {
    for (const k of e.keys) if (!sizes.has(k)) missing.add(k);
    const total = e.keys.reduce((n, k) => n + (sizes.get(k) ?? 0), 0);
    if (total > MAX_EMAIL_FILES_BYTES) out.push(`The email “${e.subject}” carries ${sizeWords(total)} of files; an email can carry ${sizeWords(MAX_EMAIL_FILES_BYTES)}.`);
  }
  return [...[...missing].map((k) => `Upload “${label(k)}” first (Details, Files).`), ...out];
}
