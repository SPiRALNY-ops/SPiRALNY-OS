/**
 * What an automation sends, for reading before it's switched on (Settings → an automation): each
 * email in the branded layout a lead gets, each text and team alert in full. Merge fields show as
 * labelled blanks ("first name"), never a made-up lead, and each preview lists what fills its
 * blanks and what happens when a lead has nothing for one.
 */
import { brandedEmailHtml, escapeHtml } from "@/lib/messaging/render";
import { bodyToHtml } from "./compose";
import type { Step } from "./definition";
import { blankName } from "./describe";

export { blankName };

export type Part = string | { field: string };
/** A blank and its fallback: "there" fills it when unknown, "" leaves it out, null means it isn't sent. */
export type Blank = { field: string; fallback: string | null };
export type StepPreview =
  | { kind: "email"; subject: Part[]; html: string; blanks: Blank[] }
  | { kind: "text" | "alert"; body: Part[]; blanks: Blank[] };

const FIELD = /\{\{\s*([a-zA-Z_.]+)\s*(?:\|([^}]*))?\}\}/g;

function noteBlank(blanks: Blank[], raw: string, fallback: string | undefined) {
  const field = blankName(raw);
  const fb = fallback === undefined ? null : fallback.trim();
  if (!blanks.some((b) => b.field === field && b.fallback === fb)) blanks.push({ field, fallback: fb });
}

/** Words and blanks, in order. */
export function parts(template: string, blanks: Blank[] = []): Part[] {
  const out: Part[] = [];
  let last = 0;
  for (const m of template.matchAll(FIELD)) {
    if (m.index! > last) out.push(template.slice(last, m.index));
    out.push({ field: blankName(m[1]) });
    noteBlank(blanks, m[1], m[2]);
    last = m.index! + m[0].length;
  }
  if (last < template.length) out.push(template.slice(last));
  return out;
}

// A character no one types, to carry a blank's place through the HTML layout.
const MARK = "⁣";
const DEAD_LINK = "https://blank.invalid/";
const BLANK_STYLE = "border:1px dashed #666666;border-radius:4px;padding:0 4px;background:#f4f4f4;color:#252526;font-weight:bold";
/** Where the postal address goes while Settings has none: a labelled blank, never a footer quietly without it. */
const NO_ADDRESS = `${MARK}address${MARK}`;
const NO_ADDRESS_WORDS = "Postal address: add it in Settings, Sending";

/**
 * The email as a lead gets it, blanks drawn as dashed boxes; a link to a blank goes nowhere here. With no
 * postal address in Settings yet, its place in the footer is a labelled blank too (a real email can't go
 * without one: `postalAddressProblem`).
 */
export function emailPreviewHtml(body: string, blanks: Blank[], companyAddress: string): string {
  const names: string[] = [];
  const marked = body.replace(FIELD, (whole: string, raw: string, fallback: string | undefined, offset: number, all: string) => {
    noteBlank(blanks, raw, fallback);
    if (all[offset - 1] === "(" && all[offset + whole.length] === ")") return `${DEAD_LINK}${names.length}`;
    names.push(blankName(raw));
    return `${MARK}${names.length - 1}${MARK}`;
  });
  const html = brandedEmailHtml({
    bodyHtml: bodyToHtml(marked),
    footer: { unsubscribeUrl: "#", companyAddress: companyAddress.trim() ? companyAddress : NO_ADDRESS },
    logoUrl: "/brand/spiralny-logo@2x.png",
  });
  return html
    .replace(NO_ADDRESS, `<span style="${BLANK_STYLE}">${escapeHtml(NO_ADDRESS_WORDS)}</span>`)
    .replace(new RegExp(`${MARK}(\\d+)${MARK}`, "g"), (_, n: string) => `<span style="${BLANK_STYLE}">${escapeHtml(names[Number(n)] ?? "")}</span>`)
    .replaceAll(new RegExp(`href="${DEAD_LINK.replace(/[.]/g, "\\.")}\\d+"`, "g"), 'href="#"');
}

/** Every email, text and alert in the steps (inside "if" branches too), by step id. */
export function previewSteps(steps: Step[], companyAddress: string, out: Record<string, StepPreview> = {}): Record<string, StepPreview> {
  for (const s of steps) {
    if (s.type === "email") {
      const blanks: Blank[] = [];
      const subject = parts(s.subject, blanks);
      out[s.id] = { kind: "email", subject, html: emailPreviewHtml(s.body, blanks, companyAddress), blanks };
    } else if (s.type === "text" || s.type === "alert") {
      const blanks: Blank[] = [];
      out[s.id] = { kind: s.type, body: parts(s.type === "text" ? s.body : s.text, blanks), blanks };
    } else if (s.type === "if") {
      previewSteps(s.then, companyAddress, out);
      if (s.else) previewSteps(s.else, companyAddress, out);
    }
  }
  return out;
}

/** "first name (“there” if it isn't known) and meeting time (not sent without it)". */
export function describeBlanks(blanks: Blank[]): string {
  const words = blanks.map((b) =>
    b.fallback === null ? `${b.field} (not sent without it)` : b.fallback === "" ? `${b.field} (left out if it isn't known)` : `${b.field} (“${b.fallback}” if it isn't known)`,
  );
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "");
}
