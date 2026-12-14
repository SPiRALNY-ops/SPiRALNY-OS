/**
 * What an automation's email or text says for one lead: its merge fields filled (the lead's, plus
 * the appointment or form that started the run), and an email in Spiral NY's branded layout with
 * the footer US law asks of automated email (the postal address and an unsubscribe link).
 */
import { brandedEmailHtml, escapeHtml, fieldsIn, footerText, merge, textToHtml, type MergeContext } from "@/lib/messaging/render";
import { AUTOMATION_FIELDS } from "./definition";
import type { LeadState, RunContext } from "./state";

const FIELD = /\{\{\s*([a-zA-Z_.]+)\s*(?:\|([^}]*))?\}\}/g;
const AUTOMATION_KEYS = new Set<string>(AUTOMATION_FIELDS.map((f) => f.key));

/** The run's own values for the automation-only fields ("Thursday, December 3", "12:30 PM"). */
/** The Welcome (onboarding) form for a plan (lib/forms). */
export const welcomeSlug = (plan: string | null) => (plan === "Park Your License" ? "welcome-park-license" : plan === "Referral" ? "welcome-referral" : "welcome");

/**
 * The lead's own link to the Welcome form for their plan: single-use and signed for them
 * (lib/forms/security.ts welcomeToken, passed in as `sign`). Without a way to sign, there's no link.
 */
export function onboardingLink(appUrl: string | null, plan: string | null, sign?: (slug: string) => string): string | null {
  if (!appUrl || !sign) return null;
  const slug = welcomeSlug(plan);
  return `${appUrl.replace(/\/$/, "")}/f/${slug}?t=${sign(slug)}`;
}

/**
 * The website page a form was filled on, only when it's an https page of spiralny.com: the address
 * comes from the form itself (a hidden field anyone could change), so nothing else ever becomes a link.
 */
export function sitePage(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || !(u.hostname === "spiralny.com" || u.hostname.endsWith(".spiralny.com")) || u.username || u.password) return null;
    u.search = "";
    u.hash = "";
    const s = u.toString();
    return /[\s()<>"'\]\[]/.test(s) ? null : s;
  } catch {
    return null;
  }
}

export function automationValues(
  context: RunContext,
  timeZone: string,
  extra: { appUrl?: string | null; plan?: string | null; sign?: (slug: string) => string } = {},
): Record<string, string | null> {
  const start = typeof context.startsAt === "string" ? new Date(context.startsAt) : null;
  const ok = start && !Number.isNaN(start.getTime());
  return {
    appointment_date: ok ? new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone }).format(start!) : null,
    appointment_time: ok
      ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" }).format(start!).replace(/ /g, " ")
      : null,
    appointment_place: typeof context.place === "string" && context.place.trim() ? context.place.trim() : null,
    form_name: typeof context.formName === "string" && context.formName.trim() ? context.formName.trim() : null,
    form_page: sitePage(context.pageUrl),
    onboarding_link: onboardingLink(extra.appUrl ?? null, extra.plan ?? (typeof context.plan === "string" ? context.plan : null), extra.sign),
  };
}

type Filled = { ok: true; text: string } | { ok: false; error: string };

/** Fills the automation-only fields, then the lead's (R1's merge: unknown or blank fields are errors). */
/** Exported for "Try it": the email's own words, links and all, before they become text or HTML. */
export function fill(template: string, lead: LeadState, values: Record<string, string | null>, escape: (s: string) => string = (s) => s): Filled {
  let blank: string | null = null;
  const withRun = template.replace(FIELD, (whole, raw: string, fallback: string | undefined) => {
    const key = raw.toLowerCase();
    if (!AUTOMATION_KEYS.has(key)) return whole;
    const v = values[key] ?? (fallback !== undefined ? fallback.trim() : null);
    if (v === null) {
      blank ??= key;
      return whole;
    }
    return escape(v);
  });
  if (blank) return { ok: false, error: `{{${blank}}} has nothing to fill it for this lead.` };
  const ctx: MergeContext = { lead: { full_name: lead.full_name, email: lead.email, phone: lead.phone, plan: (lead.plan as never) ?? null }, sender: null };
  return merge(withRun, ctx, escape);
}

/** Fields an automation's text uses that it can't fill: unknown ones, and "your name" (no one is sending). */
export function unusableFields(template: string): string[] {
  const known = new Set(["first_name", "last_name", "full_name", "email", "phone", "plan", "contact.first_name", "contact.firstname", "contact.last_name", "contact.lastname", "contact.name", "contact.full_name", "contact.email", "contact.phone", "name", ...AUTOMATION_KEYS]);
  return [...new Set(fieldsIn(template).filter((k) => !known.has(k)))];
}

export type ComposedEmail = { subject: string; text: string; html: string };

const LINK = /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g;
const BUTTON_LINE = /^\s*\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+)\)\s*$/;

/** Words between links: their own links and escaping, keeping the space either side ("Manhattan. [Book]"). */
function inline(words: string): string {
  if (!words) return "";
  if (!words.trim()) return " ";
  const html = textToHtml(words).replace(/^<p[^>]*>|<\/p>$/g, "");
  return `${/^\s/.test(words) ? " " : ""}${html}${/\s$/.test(words) ? " " : ""}`;
}

/**
 * An automation email's body as HTML: paragraphs on blank lines; a line that is only
 * [Button text](https://…) becomes a button (charcoal, like spiralny.com's own); [text](link) inside
 * a line becomes a link; bare web addresses become links too.
 */
export function bodyToHtml(body: string): string {
  return body
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split("\n");
      if (lines.length === 1) {
        const b = BUTTON_LINE.exec(lines[0]);
        if (b)
          return `<p style="margin:0 0 1.25em"><a href="${escapeHtml(b[2])}" style="display:inline-block;background:#252526;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px">${escapeHtml(b[1])}</a></p>`;
      }
      const html = lines
        .map((line) => {
          let out = "";
          let last = 0;
          for (const m of line.matchAll(LINK)) {
            out += inline(line.slice(last, m.index));
            out += `<a href="${escapeHtml(m[2])}" style="color:#252526">${escapeHtml(m[1])}</a>`;
            last = m.index! + m[0].length;
          }
          return out + inline(line.slice(last));
        })
        .join("<br>");
      return `<p style="margin:0 0 1em">${html}</p>`;
    })
    .join("");
}

/** The plain-text version: [text](link) reads "text: link". */
export const bodyToText = (body: string) => body.replace(LINK, (_, t: string, u: string) => (u.startsWith("mailto:") ? t : `${t}: ${u}`));

/** The email for one lead. `body` is plain text (paragraphs on blank lines); links become links. */
export function composeEmail(
  step: { subject: string; body: string },
  lead: LeadState,
  values: Record<string, string | null>,
  footer: { unsubscribeUrl: string | null; companyAddress: string; logoUrl: string | null },
): { ok: true; email: ComposedEmail } | { ok: false; error: string } {
  const subject = fill(step.subject, lead, values);
  if (!subject.ok) return subject;
  const body = fill(step.body, lead, values);
  if (!body.ok) return body;
  const f = { unsubscribeUrl: footer.unsubscribeUrl, companyAddress: footer.companyAddress };
  return {
    ok: true,
    email: {
      subject: subject.text.replace(/\s+/g, " ").trim(),
      text: `${bodyToText(body.text).trim()}\n\n--\n${footerText(f)}`,
      html: brandedEmailHtml({ bodyHtml: bodyToHtml(body.text), footer: f, logoUrl: footer.logoUrl, preheader: bodyToText(body.text).replace(/\s+/g, " ").slice(0, 120) }),
    },
  };
}

export function composeText(step: { body: string }, lead: LeadState, values: Record<string, string | null>): Filled {
  const t = fill(step.body, lead, values);
  return t.ok ? { ok: true, text: t.text.trim() } : t;
}

export { escapeHtml };
