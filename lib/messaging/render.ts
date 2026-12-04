/**
 * Turning what the team writes into what the lead receives:
 *  - merge fields: {{first_name}}, or {{first_name|there}} with a fallback for a blank value
 *    (HighLevel's {{contact.first_name}} spelling works too, so imported templates keep working);
 *  - a plain-text message as simple HTML that reads like a person's own email;
 *  - the branded layout for automated and marketing email, with the unsubscribe footer;
 *  - the new part of an incoming email, without the quoted thread below it.
 */
import { formatPhone } from "@/lib/leads/format";
import { PLAN_LABELS, type Plan } from "@/lib/leads/types";
import { plainName } from "@/lib/names";

export type MergeContext = {
  lead: { full_name: string | null; email: string | null; phone: string | null; plan: Plan | null } | null;
  sender: { name: string | null; email: string | null } | null;
};

const firstWord = (s: string | null | undefined) => s?.trim().split(/\s+/)[0] || null;
const lastWord = (s: string | null | undefined) => {
  const words = s?.trim().split(/\s+/) ?? [];
  return words.length > 1 ? words.at(-1)! : null;
};

/** Every field a template can use, with what it means (shown in the composer's field picker). */
export const MERGE_FIELDS = [
  { key: "first_name", label: "Their first name" },
  { key: "last_name", label: "Their last name" },
  { key: "full_name", label: "Their full name" },
  { key: "email", label: "Their email" },
  { key: "phone", label: "Their phone" },
  { key: "plan", label: "Their plan" },
  { key: "my_first_name", label: "Your first name" },
  { key: "my_name", label: "Your full name" },
] as const;
export type MergeKey = (typeof MERGE_FIELDS)[number]["key"];

/** HighLevel's names for the same fields. */
const ALIASES: Record<string, MergeKey> = {
  "contact.first_name": "first_name",
  "contact.firstname": "first_name",
  "contact.last_name": "last_name",
  "contact.lastname": "last_name",
  "contact.name": "full_name",
  "contact.full_name": "full_name",
  "contact.email": "email",
  "contact.phone": "phone",
  "user.first_name": "my_first_name",
  "user.name": "my_name",
  name: "full_name",
};

function value(key: MergeKey, c: MergeContext): string | null {
  // A "name" that looks like a link counts as no name (see plainName).
  const l = c.lead && !plainName(c.lead.full_name) ? { ...c.lead, full_name: null } : c.lead;
  switch (key) {
    case "first_name":
      return firstWord(l?.full_name);
    case "last_name":
      return lastWord(l?.full_name);
    case "full_name":
      return l?.full_name?.trim() || null;
    case "email":
      return l?.email ?? null;
    case "phone":
      return l?.phone ? formatPhone(l.phone) : null; // as people write it: (917) 555-0134
    case "plan":
      return l?.plan ? PLAN_LABELS[l.plan] : null;
    case "my_first_name":
      return firstWord(c.sender?.name);
    case "my_name":
      return c.sender?.name?.trim() || null;
  }
}

const FIELD = /\{\{\s*([a-zA-Z_.]+)\s*(?:\|([^}]*))?\}\}/g;

export type MergeResult = { ok: true; text: string } | { ok: false; error: string };

/**
 * Fills the merge fields. `escape` is applied to the values (HTML templates). A field that's blank
 * for this lead with no fallback is an error rather than "Hi ," in front of a lead.
 */
export function merge(template: string, c: MergeContext, escape: (s: string) => string = (s) => s): MergeResult {
  const unknown = new Set<string>();
  const blank = new Set<string>();
  const text = template.replace(FIELD, (whole, rawKey: string, fallback: string | undefined) => {
    const lower = rawKey.toLowerCase();
    const key = (MERGE_FIELDS.some((f) => f.key === lower) ? lower : ALIASES[lower]) as MergeKey | undefined;
    if (!key) {
      unknown.add(rawKey);
      return whole;
    }
    const v = value(key, c) ?? (fallback !== undefined ? fallback.trim() : null);
    if (v === null) {
      blank.add(key);
      return whole;
    }
    return escape(v);
  });
  if (unknown.size) return { ok: false, error: `Spiral OS doesn't know ${[...unknown].map((k) => `{{${k}}}`).join(", ")}.` };
  if (blank.size) {
    const k = [...blank][0];
    return { ok: false, error: `{{${k}}} is blank for this lead (or isn't a plain name). Fill it in, or give it a fallback like {{${k}|there}}.` };
  }
  return { ok: true, text };
}

/** The merge fields a template uses (for checking an automation's template before it goes live). */
export function fieldsIn(template: string): string[] {
  return [...template.matchAll(FIELD)].map((m) => m[1].toLowerCase());
}

/** Fields a template uses that Spiral OS doesn't know (a typo like {{frist_name}}). */
export function unknownFields(template: string): string[] {
  return [...new Set(fieldsIn(template).filter((k) => !MERGE_FIELDS.some((f) => f.key === k) && !ALIASES[k]))];
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

/** Plain text as HTML: paragraphs on blank lines, line breaks kept, web addresses as links. */
export function textToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .map((para) => {
      const html = para
        .split("\n")
        .map((line) => {
          let out = "";
          let last = 0;
          for (const m of line.matchAll(URL_RE)) {
            out += escapeHtml(line.slice(last, m.index));
            const url = m[0];
            out += `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;
            last = m.index! + url.length;
          }
          return out + escapeHtml(line.slice(last));
        })
        .join("<br>");
      return `<p style="margin:0 0 1em">${html}</p>`;
    })
    .join("");
}

const FONT = "font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#252526";

/** A person's own email: their words and signature, nothing that looks like a newsletter. */
export function personalEmailHtml(bodyText: string, signature: string | null): string {
  const sig = signature?.trim() ? `<div style="margin-top:1.25em;color:#555555">${textToHtml(signature)}</div>` : "";
  return `<div style="${FONT}">${textToHtml(bodyText)}${sig}</div>`;
}

export function personalEmailText(bodyText: string, signature: string | null): string {
  const body = bodyText.replace(/\r\n?/g, "\n").trim();
  return signature?.trim() ? `${body}\n\n${signature.trim()}` : body;
}

export type Footer = { unsubscribeUrl: string | null; companyAddress: string };

/** The footer automated and marketing email carries: why they got it, the address, unsubscribe. */
function footerHtml(f: Footer): string {
  const unsub = f.unsubscribeUrl
    ? ` <a href="${escapeHtml(f.unsubscribeUrl)}" style="color:#555555;text-decoration:underline">Unsubscribe</a>`
    : "";
  const address = f.companyAddress ? `${escapeHtml(f.companyAddress)}<br>` : "";
  return `<p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#555555">${address}You're getting this because you were in touch with Spiral NY.${unsub}</p>`;
}

export function footerText(f: Footer): string {
  const lines = [f.companyAddress, "You're getting this because you were in touch with Spiral NY."];
  if (f.unsubscribeUrl) lines.push(`Unsubscribe: ${f.unsubscribeUrl}`);
  return lines.filter(Boolean).join("\n");
}

/**
 * Spiral NY's branded email: the charcoal bar with the SPiRALNY logo (spiralny.com's own look),
 * the message on white, and the footer. Tables and inline styles, because that is what email
 * clients render reliably.
 */
export function brandedEmailHtml(opts: { bodyHtml: string; footer: Footer; logoUrl: string | null; preheader?: string }): string {
  const logo = opts.logoUrl
    ? `<img src="${escapeHtml(opts.logoUrl)}" width="140" alt="SPiRALNY" style="display:block;border:0;height:auto;max-width:140px">`
    : `<span style="font-family:Arial,Helvetica,sans-serif;font-size:20px;font-weight:bold;color:#ffffff">SPiRALNY</span>`;
  const pre = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(opts.preheader)}</div>`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#f4f4f4">${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#252526;padding:18px 28px;border-bottom:4px solid #f26033">${logo}</td></tr>
<tr><td style="padding:28px;${FONT}">${opts.bodyHtml}</td></tr>
<tr><td style="padding:0 28px 28px">${footerHtml(opts.footer)}</td></tr>
</table></td></tr></table></body></html>`;
}

/**
 * The part of an incoming email the person actually wrote: everything above the quoted thread
 * ("On Tue, Dec 1, Marcel wrote:", Outlook's "From:" block, "-----Original Message-----", or lines
 * starting with ">").
 */
export function newPart(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(t)) break;
    if (/^On\s.+\bwrote:\s*$/i.test(t)) break;
    // "On Tue, Dec 1, 2026 at 3:05 PM Marcel Bellucci <info@spiralny.com>" wrapped over two lines.
    if (/^On\s.+/i.test(t) && /wrote:\s*$/i.test(lines[i + 1]?.trim() ?? "") && t.length < 200) break;
    if (/^From:\s/i.test(t) && lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date|To|Subject):\s/i.test(l.trim()))) break;
    if (t.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** One short line for lists: the new part, whitespace collapsed, cut at a word. */
export function snippetOf(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  // Never half an emoji (a cut through one leaves a lone surrogate, which can't be stored as JSON).
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd().toWellFormed().replace(/\uFFFD$/, "")}…`;
}

/** An HTML email's text, for a snippet when it came without a plain-text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
