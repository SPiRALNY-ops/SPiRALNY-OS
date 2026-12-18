/**
 * Reading a message's full email and its attachments for someone signed in to Leads. Attachments
 * of incoming email stay in Gmail and are read from there when opened; pictures texted in are
 * read from Twilio. A file is always sent as a download in its own sandbox, so an attached web
 * page can't run as Spiral OS.
 */
import type { Db } from "@/lib/db/types";

type Tx = Pick<Db, "query">;

/** The full HTML of an email on a lead who is on the board, or null. */
export async function fullEmail(db: Tx, messageId: string): Promise<{ html: string; subject: string | null } | null> {
  const [m] = await db.query<{ body_html: string | null; body_text: string | null; subject: string | null }>(
    `select m.body_html, m.body_text, m.subject from spiral.messages m
       join spiral.people p on p.id = m.person_id and p.removed_at is null and p.origin <> 'lead_sheet'
      where m.id = $1 and m.channel = 'email'`,
    [messageId],
  );
  if (!m) return null;
  return { html: m.body_html ?? `<pre style="white-space:pre-wrap;font-family:inherit">${escape(m.body_text ?? "")}</pre>`, subject: m.subject };
}

const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

export type AttachmentSource =
  | { kind: "gmail"; gmailMessageId: string; attachmentId: string; filename: string; contentType: string }
  | { kind: "twilio"; url: string; filename: string; contentType: string }
  | { kind: "stored"; path: string; filename: string; contentType: string };

export async function attachmentSource(db: Tx, messageId: string, attachmentId: string): Promise<AttachmentSource | null> {
  const [a] = await db.query<{
    filename: string;
    content_type: string;
    storage_path: string | null;
    provider_ref: string | null;
    provider: string | null;
    provider_id: string | null;
  }>(
    `select a.filename, a.content_type, a.storage_path, a.provider_ref, m.provider, m.provider_id
       from spiral.message_attachments a
       join spiral.messages m on m.id = a.message_id
       left join spiral.people p on p.id = m.person_id
      where a.id = $1 and a.message_id = $2
        -- A lead's (still on the board), or a call no lead belongs to (a hidden number's voicemail).
        and (case when m.person_id is null then m.channel = 'call' else p.removed_at is null and p.origin <> 'lead_sheet' end)`,
    [attachmentId, messageId],
  );
  if (!a) return null;
  if (a.storage_path) return { kind: "stored", path: a.storage_path, filename: a.filename, contentType: a.content_type };
  if (a.provider === "gmail" && a.provider_id && a.provider_ref) {
    return { kind: "gmail", gmailMessageId: a.provider_id, attachmentId: a.provider_ref, filename: a.filename, contentType: a.content_type };
  }
  if (a.provider === "twilio" && a.provider_ref?.startsWith("https://api.twilio.com/")) {
    return { kind: "twilio", url: a.provider_ref, filename: a.filename, contentType: a.content_type };
  }
  return null;
}

/** Pictures a browser can show safely in an <img> (never SVG, which can carry script). */
const INLINE_IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/**
 * Headers for a file download: its name, its type, and a sandbox so it never runs as a page. A
 * picture can be shown in place (`inline`, for a thumbnail); anything else always downloads.
 */
export function downloadHeaders(filename: string, contentType: string, opts: { inline?: boolean } = {}): Record<string, string> {
  const safe = filename.replace(/[\r\n"\\]/g, "_");
  const inline = opts.inline && INLINE_IMAGES.has(contentType);
  return {
    "content-type": contentType || "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename="${safe.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "content-security-policy": "sandbox",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  };
}

/**
 * A file as the response, answering a byte range when one is asked for: Safari (iPhones too) plays a
 * recording or voicemail only from a server that does, asking for the first bytes before the rest. One
 * range at a time (a list of them gets the whole file, as the standard allows); one past the end is 416.
 */
export function fileResponse(request: Request, bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string>): Response {
  const size = bytes.byteLength;
  const base = { ...headers, "accept-ranges": "bytes" };
  const m = request.headers.get("range")?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return new Response(bytes, { headers: { ...base, "content-length": String(size) } });
  // "bytes=-500" is the last 500 bytes; "bytes=100-" is from 100 to the end.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
  return new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
  });
}
