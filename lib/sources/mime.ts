/**
 * Email as the Gmail API wants it (an RFC 2822 message, base64url-encoded: users.messages.send,
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages) and as it
 * gives it back (a parsed payload of parts with base64url bodies).
 *
 * Built by hand on purpose: a few dozen lines, no dependency, and every header is ours. Header
 * values never contain a line break (that would let text in a subject add headers of its own).
 */
import { randomBytes } from "node:crypto";

export type Address = { name?: string | null; address: string };
export type MimeAttachment = { filename: string; contentType: string; content: Buffer };

export type MimeMessage = {
  from: Address;
  to: Address;
  subject: string;
  text: string;
  html: string;
  /** "<id@domain>" */
  messageId: string;
  inReplyTo?: string | null;
  references?: string | null;
  /** Where replies go, when not to From (RFC 5322 Reply-To: one address or a few). */
  replyTo?: Address[] | null;
  /** RFC 2369 + RFC 8058: the one-click URL first, then a mailto. */
  listUnsubscribe?: { url: string; mailto?: string } | null;
  attachments?: MimeAttachment[];
  date?: Date;
};

const CRLF = "\r\n";
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/** RFC 2047 encoded-words for anything outside plain ASCII, in pieces short enough for one line each. */
export function encodeHeaderText(value: string): string {
  const v = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const words: string[] = [];
  let chunk = "";
  for (const ch of v) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join(`${CRLF} `);
}

const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

export function formatAddress(a: Address): string {
  const address = oneLine(a.address);
  if (!ADDRESS.test(address)) throw new Error(`Not an email address: ${address}`);
  const name = a.name ? oneLine(a.name) : "";
  if (!name) return address;
  const display = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/(["\\])/g, "\\$1")}"` : encodeHeaderText(name);
  return `${display} <${address}>`;
}

/** Base64 wrapped at 76 characters, as MIME requires. */
function base64Lines(content: Buffer): string {
  return (content.toString("base64").match(/.{1,76}/g) ?? []).join(CRLF);
}

/** RFC 2231 filename for attachments with any characters. */
function filenameParams(filename: string): string {
  const clean = oneLine(filename).replace(/[\\/]/g, "_") || "file";
  if (/^[\x20-\x7e]*$/.test(clean) && !/["]/.test(clean)) return `filename="${clean}"`;
  return `filename*=UTF-8''${encodeURIComponent(clean)}`;
}

const boundary = () => `spiral_${randomBytes(12).toString("hex")}`;

function part(contentType: string, body: Buffer, extra: string[] = []): string {
  return [`Content-Type: ${contentType}`, "Content-Transfer-Encoding: base64", ...extra, "", base64Lines(body)].join(CRLF);
}

function multipart(type: string, parts: string[]): { contentType: string; body: string } {
  const b = boundary();
  const body = parts.map((p) => `--${b}${CRLF}${p}`).join(CRLF) + `${CRLF}--${b}--`;
  return { contentType: `multipart/${type}; boundary="${b}"`, body };
}

/** The whole message as text with CRLF line ends. */
export function buildMime(m: MimeMessage): string {
  const alternative = multipart("alternative", [
    part("text/plain; charset=UTF-8", Buffer.from(m.text, "utf8")),
    part("text/html; charset=UTF-8", Buffer.from(m.html, "utf8")),
  ]);
  const content = m.attachments?.length
    ? multipart("mixed", [
        `Content-Type: ${alternative.contentType}${CRLF}${CRLF}${alternative.body}`,
        ...m.attachments.map((a) =>
          part(`${oneLine(a.contentType)}; name="${oneLine(a.filename).replace(/["\\]/g, "_")}"`, a.content, [
            `Content-Disposition: attachment; ${filenameParams(a.filename)}`,
          ]),
        ),
      ])
    : alternative;

  const headers = [
    `From: ${formatAddress(m.from)}`,
    `To: ${formatAddress(m.to)}`,
    `Subject: ${encodeHeaderText(m.subject)}`,
    `Date: ${(m.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${oneLine(m.messageId)}`,
  ];
  if (m.replyTo?.length) headers.push(`Reply-To: ${m.replyTo.map(formatAddress).join(", ")}`);
  if (m.inReplyTo) headers.push(`In-Reply-To: ${oneLine(m.inReplyTo)}`);
  if (m.references) headers.push(`References: ${oneLine(m.references)}`);
  if (m.listUnsubscribe) {
    const targets = [`<${oneLine(m.listUnsubscribe.url)}>`];
    if (m.listUnsubscribe.mailto) targets.push(`<mailto:${oneLine(m.listUnsubscribe.mailto)}>`);
    headers.push(`List-Unsubscribe: ${targets.join(", ")}`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }
  headers.push("MIME-Version: 1.0", `Content-Type: ${content.contentType}`);
  return `${headers.join(CRLF)}${CRLF}${CRLF}${content.body}${CRLF}`;
}

/** Gmail's `raw`: the message, base64url. */
export const toRaw = (mime: string) => Buffer.from(mime, "utf8").toString("base64url");

// ---- Reading what Gmail gives back -------------------------------------------------------------

export type GmailPayload = {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPayload[];
};

export type ReadMessage = {
  headers: Map<string, string>;
  text: string | null;
  html: string | null;
  /** A bounce's machine-readable report (RFC 3464 message/delivery-status: "Action:", "Status:"). */
  deliveryStatus: string | null;
  attachments: { filename: string; contentType: string; size: number; attachmentId: string }[];
};

function decodeBody(data: string, contentType: string | undefined): string {
  const bytes = Buffer.from(data, "base64url");
  const charset = /charset="?([^";\s]+)"?/i.exec(contentType ?? "")?.[1]?.toLowerCase() ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** Header names lower-cased; the first value wins (as mail clients show them). */
export function headerMap(headers: { name: string; value: string }[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const h of headers ?? []) if (!map.has(h.name.toLowerCase())) map.set(h.name.toLowerCase(), h.value);
  return map;
}

/** The first text and HTML bodies (not inside an attachment), a bounce's delivery report, and the list of attachments. */
export function readPayload(payload: GmailPayload | undefined): ReadMessage {
  const out: ReadMessage = { headers: headerMap(payload?.headers), text: null, html: null, deliveryStatus: null, attachments: [] };
  const walk = (p: GmailPayload | undefined) => {
    if (!p) return;
    const type = (p.mimeType ?? "").toLowerCase();
    const contentType = headerMap(p.headers).get("content-type");
    if ((type === "message/delivery-status" || type === "message/global-delivery-status") && out.deliveryStatus === null && p.body?.data) {
      out.deliveryStatus = decodeBody(p.body.data, contentType);
      return;
    }
    if (p.filename && p.body?.attachmentId) {
      out.attachments.push({ filename: p.filename, contentType: type || "application/octet-stream", size: p.body.size ?? 0, attachmentId: p.body.attachmentId });
      return;
    }
    if (type === "text/plain" && out.text === null && p.body?.data) out.text = decodeBody(p.body.data, contentType);
    else if (type === "text/html" && out.html === null && p.body?.data) out.html = decodeBody(p.body.data, contentType);
    for (const child of p.parts ?? []) walk(child);
  };
  walk(payload);
  return out;
}

/** A To/Cc list split at its commas: one inside quotes or angle brackets doesn't end an address. */
function splitList(value: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let angle = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"' && value[i - 1] !== "\\") quoted = !quoted;
    else if (!quoted && c === "<") angle++;
    else if (!quoted && c === ">") angle = Math.max(0, angle - 1);
    else if (!quoted && angle === 0 && c === ",") {
      out.push(value.slice(start, i));
      start = i + 1;
    }
  }
  out.push(value.slice(start));
  return out;
}

/** The first address of a To/Cc list: '"Doe, Jane" <jane@x.com>, bo@y.com' -> Jane's. */
export function firstAddress(value: string | undefined): Address | null {
  if (!value) return null;
  return parseAddress(splitList(value)[0]);
}

/**
 * Every address of a To/Cc/Bcc list. One that can't be read (a group like "undisclosed-recipients:;")
 * is null, so a list with one is never taken for a list without it.
 */
export function addressList(value: string | undefined): (Address | null)[] {
  if (!value?.trim()) return [];
  return splitList(value)
    .filter((s) => s.trim())
    .map(parseAddress);
}

/** "Jane Doe <jane@x.com>" -> { name: "Jane Doe", address: "jane@x.com" }; a bare address works too. */
export function parseAddress(value: string | undefined): Address | null {
  if (!value) return null;
  const angle = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(value);
  const address = (angle ? angle[2] : value).trim().toLowerCase();
  if (!ADDRESS.test(address)) return null;
  const name = angle?.[1]?.trim() || null;
  return { name: name ? decodeHeaderText(name) : null, address };
}

/** Undo RFC 2047 encoded-words (B and Q) in a header someone else wrote. */
export function decodeHeaderText(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, charset: string, enc: string, text: string) => {
      const bytes =
        enc.toUpperCase() === "B"
          ? Buffer.from(text, "base64")
          : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
      try {
        return new TextDecoder(charset.toLowerCase()).decode(bytes);
      } catch {
        return bytes.toString("utf8");
      }
    });
}
