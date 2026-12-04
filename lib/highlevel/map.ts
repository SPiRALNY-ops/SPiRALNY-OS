/**
 * How HighLevel's records become Spiral OS's: who comes across to Leads and why, which stage they
 * land in, what each custom field becomes, which channels they opted out of, and how a HighLevel
 * message reads as a Spiral OS message. Pure functions, so every rule is tested on its own
 * (lib/highlevel/highlevel.test.ts) and shown in plain words in Settings.
 *
 * Never kept: HighLevel's "Create your Password" field, or any field or form answer named like a
 * password, PIN or social security number. The check runs on every custom field and every form
 * answer before anything is written.
 */
import { htmlToText, newPart, snippetOf } from "@/lib/messaging/render";
import type { MessageStatus, Purpose } from "@/lib/messaging/types";
import type { Stage } from "@/lib/people";
import { toE164, toStoredPhone } from "@/lib/phone";
import type { Plan } from "@/lib/plans";
import { zonedInstant } from "@/lib/time";
import { parseAddress } from "@/lib/sources/mime";
import type { HlContact, HlCustomField, HlEvent, HlMessage } from "@/lib/sources/highlevel";
import { AGENT_TAGS, DORMANT_DAYS, KEY_TAGS, type Reason } from "./rules";

export { AGENT_TAGS, DORMANT_DAYS, KEY_TAGS, REASONS, REASON_KEYS, type Reason } from "./rules";

// ---------------------------------------------------------------------------------------------
// Secrets

const SECRET = /pass\s*word|passcode|passwd|\bpin\b|\bssn\b|social\s*security/i;

/** A field or form answer Spiral OS must never store. */
export function isSecret(name: string | null | undefined): boolean {
  return SECRET.test(String(name ?? "").replace(/[_.]/g, " "));
}

// ---------------------------------------------------------------------------------------------
// Custom fields

export type FieldTarget =
  | { to: "license" }
  | { to: "custom"; key: string; label: string; kind: "text" | "long_text" }
  | { to: "file"; label: string }
  | { to: "skip" };

const custom = (key: string, label: string, kind: "text" | "long_text" = "text"): FieldTarget => ({ to: "custom", key, label, kind });

/** HighLevel's fields as Spiral NY set them up (by their stable field key). */
const KNOWN: Record<string, FieldTarget> = {
  "contact.agent_license_number": { to: "license" },
  "contact.license_number": { to: "license" },
  "contact.agent_title": custom("agent_title", "Agent title"),
  "contact.your_bio": custom("bio", "Bio", "long_text"),
  "contact.agent_linkedin": custom("linkedin", "LinkedIn"),
  "contact.agent_instagram": custom("instagram", "Instagram"),
  "contact.agent_facebook": custom("facebook", "Facebook"),
  "contact.other_social": custom("other_social", "Other social"),
  "contact.how_can_we_help_you": custom("how_can_we_help", "How can we help you?", "long_text"),
  "contact.industry": custom("industry", "Industry"),
  "contact.are_you_a_realtor_from_new_york": custom("realtor_in_new_york", "Realtor in New York?"),
  "contact.notes": custom("highlevel_notes", "Notes field from HighLevel", "long_text"),
};

/** What a HighLevel custom field becomes in Spiral OS. */
export function fieldTarget(f: Pick<HlCustomField, "name" | "fieldKey" | "dataType">): FieldTarget {
  if (isSecret(f.name) || isSecret(f.fieldKey)) return { to: "skip" };
  if (f.dataType === "FILE_UPLOAD" || f.dataType === "SIGNATURE") return { to: "file", label: cleanLabel(f.name) };
  const known = f.fieldKey ? KNOWN[f.fieldKey] : undefined;
  if (known) return known;
  const fromKey = (f.fieldKey ?? "").replace(/^contact\./, "").toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const key = /^[a-z][a-z0-9_]*$/.test(fromKey) ? fromKey.slice(0, 40) : `hl_${fromKey}`.slice(0, 40);
  return custom(key, cleanLabel(f.name), f.dataType === "LARGE_TEXT" ? "long_text" : "text");
}

const cleanLabel = (name: string | null | undefined) => (String(name ?? "").trim().replace(/\s+/g, " ") || "HighLevel field").slice(0, 60);

/** Placeholders HighLevel forms and imports leave in fields ("0" for "no license number yet"). */
const PLACEHOLDER = /^(0|n\/?a|none|null|undefined|-+|\.+)$/i;

/** A field value as text, or null when it's empty or a placeholder. Files and objects aren't text. */
export function cleanValue(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) {
    const parts = v.map(cleanValue).filter((x): x is string => Boolean(x));
    return parts.length ? parts.join(", ") : null;
  }
  if (typeof v === "object") return null;
  const s = String(v).replace(/\r\n?/g, "\n").trim();
  return s && !PLACEHOLDER.test(s) ? s : null;
}

// ---------------------------------------------------------------------------------------------
// People


const lower = (tags: string[] | undefined) => (tags ?? []).map((t) => t.trim().toLowerCase());

/** "jane doe" and "JANE DOE" read as "Jane Doe"; a name typed with its own capitals stays as typed. */
function titleCase(s: string): string {
  const shouting = s === s.toUpperCase() && /[A-Z]{2}/.test(s);
  if (s !== s.toLowerCase() && !shouting) return s;
  return s.toLowerCase().replace(/(^|[\s\-'’])([a-z])/g, (_, sep: string, c: string) => sep + c.toUpperCase());
}

export function contactName(c: Pick<HlContact, "firstName" | "lastName" | "contactName">): string | null {
  const joined = [c.firstName, c.lastName].map((x) => x?.trim()).filter(Boolean).join(" ");
  const name = (joined || c.contactName?.trim() || "").replace(/\s+/g, " ");
  // HighLevel names a contact with no name after its email address or phone number; neither is a name.
  if (!name || name.includes("@") || !/\p{L}/u.test(name)) return null;
  return titleCase(name).slice(0, 200);
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const contactEmail = (c: Pick<HlContact, "email">) => {
  const e = c.email?.trim().toLowerCase() ?? "";
  return EMAIL.test(e) ? e : null;
};
export const contactPhone = (c: Pick<HlContact, "phone">): { e164: string; stored: string } | null => {
  const e164 = toE164(c.phone);
  return e164 ? { e164, stored: toStoredPhone(e164) } : null;
};

export function stateOf(raw: string | null | undefined): "NY" | "GA" | null {
  const s = raw?.trim().toLowerCase();
  if (s === "ny" || s === "new york") return "NY";
  if (s === "ga" || s === "georgia") return "GA";
  return null;
}

/** The plan, only where HighLevel says it plainly (a program tag, the Welcome form's "Agent title"). */
export function planFrom(tags: string[] | undefined, agentTitle: string | null, formNames: string[] = []): Plan | null {
  const t = lower(tags);
  const forms = formNames.map((f) => f.toLowerCase());
  if (t.includes("park license") || forms.some((f) => f.includes("park")) || (agentTitle && /park/i.test(agentTitle) && /licen[cs]e/i.test(agentTitle))) return "Park Your License";
  if (t.includes("referral agent") || forms.some((f) => f.includes("referral")) || (agentTitle && /^referral( agent| program)?$/i.test(agentTitle.trim()))) return "Referral";
  if (agentTitle && /100\s*%/.test(agentTitle)) return "100%";
  if (agentTitle && /(^|[^0-9])90\s*%/.test(agentTitle)) return "90%";
  return null;
}

export type OptOutChannel = "email" | "sms" | "call";

/** The channels HighLevel won't contact them on: its DND switch, each channel's DND, or the opt-out tag. */
export function optedOutChannels(c: Pick<HlContact, "dnd" | "dndSettings" | "tags">): OptOutChannel[] {
  if (c.dnd) return ["email", "sms", "call"];
  const blocked = (s: { status?: string } | undefined) => s?.status === "active" || s?.status === "permanent";
  const out = new Set<OptOutChannel>();
  if (blocked(c.dndSettings?.Email)) out.add("email");
  if (blocked(c.dndSettings?.SMS)) out.add("sms");
  if (blocked(c.dndSettings?.Call)) out.add("call");
  if (lower(c.tags).includes("opt-out")) {
    out.add("email");
    out.add("sms");
  }
  return (["email", "sms", "call"] as const).filter((x) => out.has(x));
}

// ---------------------------------------------------------------------------------------------
// What happened (facts), why they come across (reasons) and where they land (stage)

/** What HighLevel shows happened with one contact. Built up from every source, then stored. */
export type Facts = {
  forms?: string[]; // form names they filled
  welcome?: boolean; // filled a Welcome (onboarding) form
  opp?: { stage: string; status: string; at: string }; // their most recently changed opportunity
  met?: string; // latest past appointment that wasn't canceled or missed
  next?: string; // next upcoming appointment
  appt?: string; // latest appointment of any kind
  booked?: string; // HighLevel sent them an appointment confirmation (a meeting booked through Calendly or Cal.com)
  firstOut?: string; // the team's first message or call by hand that reached them
  lastOut?: string;
  tried?: string; // the team's latest try by hand that didn't (a failed text, a call nobody answered)
  lastIn?: string; // they texted or called (not a STOP reply)
  lastMail?: string; // they emailed (counts as activity, but email alone doesn't make a lead)
};

const max = (a?: string, b?: string) => (!a ? b : !b ? a : a > b ? a : b);
const min = (a?: string, b?: string) => (!a ? b : !b ? a : a < b ? a : b);

export function mergeFacts(a: Facts, b: Facts): Facts {
  const forms = [...new Set([...(a.forms ?? []), ...(b.forms ?? [])])];
  const out: Facts = {
    ...(forms.length ? { forms } : {}),
    ...(a.welcome || b.welcome ? { welcome: true } : {}),
    // The newer opportunity; on a tie, the one just read (b), which may say it was won since.
    ...(a.opp || b.opp ? { opp: !a.opp ? b.opp : !b.opp ? a.opp : a.opp.at > b.opp.at ? a.opp : b.opp } : {}),
  };
  const set = (k: "met" | "appt" | "booked" | "lastOut" | "tried" | "lastIn" | "lastMail", v?: string) => v && (out[k] = v);
  set("met", max(a.met, b.met));
  set("appt", max(a.appt, b.appt));
  set("booked", max(a.booked, b.booked));
  set("lastOut", max(a.lastOut, b.lastOut));
  set("tried", max(a.tried, b.tried));
  set("lastIn", max(a.lastIn, b.lastIn));
  set("lastMail", max(a.lastMail, b.lastMail));
  const firstOut = min(a.firstOut, b.firstOut);
  if (firstOut) out.firstOut = firstOut;
  const next = min(a.next, b.next);
  if (next) out.next = next;
  return out;
}

/** The latest moment anything real happened (HighLevel's own "last activity" counts too). */
export function lastActivity(f: Facts, hlLastActivity?: string | null): string | null {
  return [f.lastIn, f.lastMail, f.lastOut, f.tried, f.met, f.appt, f.booked, f.next, f.opp?.at, hlLastActivity ?? undefined].reduce<string | undefined>((m, v) => max(m, v), undefined) ?? null;
}


/**
 * Why a contact comes across to Leads; empty means they stay in the archive. HighLevel's own "last
 * activity" isn't a reason by itself: vendors and spam emailing info@ count as activity there.
 */
export function reasonsFor(c: Pick<HlContact, "tags">, f: Facts): Reason[] {
  const r: Reason[] = [];
  const tags = lower(c.tags);
  if (f.forms?.length) r.push("form");
  if (f.appt || f.met || f.next || f.booked) r.push("appointment");
  if (f.opp) r.push("pipeline");
  if (tags.some((t) => KEY_TAGS.includes(t))) r.push("tag");
  if (f.lastIn) r.push("reached_out");
  if (f.firstOut || f.tried) r.push("by_hand");
  return r;
}

/** Active in HighLevel in the last year but with no reason to come across (counted for the preview). */
export const activeLately = (lastActivity: string | null | undefined, now: Date) =>
  Boolean(lastActivity && Date.parse(lastActivity) > now.getTime() - 365 * 86_400_000);


const STAGE_SIGNED = /onboarding|spiral agent|won/i;

export type Placement = { stage: Stage; kind: "lead" | "agent"; why: string };

/**
 * Where a newly imported person lands. Facts decide, in this order: an agent is Signed; someone
 * who opted out of everything, was marked lost, or had nothing happen for six months is Not
 * interested (so the open stages hold only live leads); then a meeting means Thinking it over,
 * the team's own contact (or a booked meeting) means Contacted, and anyone else is New.
 */
export function placement(c: Pick<HlContact, "tags" | "lastActivity">, f: Facts, optedOut: OptOutChannel[], now: Date, dayLabel: (iso: string) => string): Placement {
  const tags = lower(c.tags);
  const agentTag = tags.find((t) => AGENT_TAGS.includes(t));
  if (agentTag) return { stage: "signed", kind: "agent", why: `tagged “${agentTag}” in HighLevel` };
  if (f.welcome) return { stage: "signed", kind: "agent", why: "filled a Welcome form in HighLevel" };
  if (f.opp && (f.opp.status === "won" || STAGE_SIGNED.test(f.opp.stage))) return { stage: "signed", kind: "agent", why: `“${f.opp.stage}” in HighLevel's pipeline` };

  if (optedOut.includes("email") && optedOut.includes("sms")) return { stage: "not_interested", kind: "lead", why: "opted out in HighLevel" };
  if (f.opp?.status === "lost") return { stage: "not_interested", kind: "lead", why: "marked lost in HighLevel" };
  const last = lastActivity(f, c.lastActivity);
  if (!last) return { stage: "not_interested", kind: "lead", why: "no activity recorded in HighLevel" };
  if (Date.parse(last) < now.getTime() - DORMANT_DAYS * 86_400_000) return { stage: "not_interested", kind: "lead", why: `nothing happened in HighLevel since ${dayLabel(last)}` };

  if (f.met || (f.opp && /interview/i.test(f.opp.stage))) return { stage: "thinking", kind: "lead", why: "met with the team" };
  if (f.firstOut || f.next || (f.opp && /appointment|no show|warm/i.test(f.opp.stage))) return { stage: "contacted", kind: "lead", why: "the team was in touch" };
  if (f.booked) return { stage: "contacted", kind: "lead", why: "booked a meeting" };
  return { stage: "new", kind: "lead", why: f.lastIn ? "reached out, no reply yet" : "no contact from the team yet" };
}

// ---------------------------------------------------------------------------------------------
// Appointments

export type ApptStatus = "booked" | "confirmed" | "showed" | "no_show" | "canceled";

export function appointmentStatus(raw: string | null | undefined): ApptStatus {
  switch ((raw ?? "").toLowerCase()) {
    case "confirmed":
      return "confirmed";
    case "showed":
      return "showed";
    case "noshow":
    case "no_show":
      return "no_show";
    case "cancelled":
    case "canceled":
    case "invalid":
      return "canceled";
    default:
      return "booked";
  }
}

/**
 * HighLevel sends times as ISO text with an offset, or epoch milliseconds. A time written without
 * an offset ("2026-12-05 10:00:00") is the calendar's own clock, so it's read in Spiral NY's time
 * zone, never the server's (UTC on Railway, which would move every meeting by hours).
 */
export function eventTime(v: string | number | undefined | null, timeZone = "America/New_York"): Date | null {
  if (v === undefined || v === null || v === "") return null;
  const local = typeof v === "string" ? /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(v.trim()) : null;
  if (local) {
    const at = zonedInstant(local[1], Number(local[2]), Number(local[3]), timeZone);
    return new Date(at.getTime() + Number(local[4] ?? 0) * 1000);
  }
  const d = typeof v === "number" || /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function factsFromEvent(e: HlEvent, now: Date, timeZone?: string): Facts {
  const start = eventTime(e.startTime, timeZone);
  if (!start || e.deleted) return {};
  const at = start.toISOString();
  const status = appointmentStatus(e.appointmentStatus);
  if (start > now) return status === "canceled" ? {} : { next: at, appt: at };
  return status === "canceled" || status === "no_show" ? { appt: at } : { met: at, appt: at };
}

// ---------------------------------------------------------------------------------------------
// Messages

export type ImportedMessage = {
  providerId: string;
  channel: "email" | "sms" | "call";
  direction: "in" | "out";
  status: MessageStatus;
  providerStatus: string | null;
  purpose: Purpose;
  at: Date;
  fromAddress: string | null;
  fromName: string | null;
  toAddress: string | null;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  snippet: string | null;
  threadKey: string | null;
  hlUserId: string | null;
  callSeconds: number | null;
  callResult: "answered" | "no_answer" | "busy" | "voicemail" | "failed" | "canceled" | null;
  isAutoReply: boolean;
  /** Files to copy: a texted picture, an email attachment (a call's recording is read separately). */
  attachments: string[];
  /** A call HighLevel holds a recording of. */
  recorded: boolean;
};

const CHANNEL: Record<string, ImportedMessage["channel"]> = { TYPE_SMS: "sms", TYPE_CALL: "call", TYPE_EMAIL: "email" };

/** Message types that are left behind, by what they are (counted in the import summary). */
export function skippedKind(type: string | undefined): string {
  if (!type) return "other";
  if (type.includes("VOICEMAIL")) return "ringless_voicemail";
  if (type.includes("INSTAGRAM")) return "instagram";
  if (type.includes("FACEBOOK")) return "facebook";
  if (type.startsWith("TYPE_ACTIVITY")) return "activity";
  return "other";
}

function outStatus(s: string | null | undefined): MessageStatus | null {
  switch ((s ?? "").toLowerCase()) {
    case "scheduled":
      return null; // HighLevel would still send it; not a past message
    case "delivered":
    case "read":
    case "opened":
    case "clicked":
      return "delivered";
    case "failed":
    case "undelivered":
    case "opt_out":
      return "failed";
    default:
      return "sent";
  }
}

function callResult(s: string | null | undefined): ImportedMessage["callResult"] {
  switch ((s ?? "").toLowerCase()) {
    case "completed":
    case "answered":
      return "answered";
    case "no-answer":
      return "no_answer";
    case "busy":
      return "busy";
    case "voicemail":
      return "voicemail";
    case "failed":
      return "failed";
    case "canceled":
      return "canceled";
    default:
      return null;
  }
}

/** Text out of an email's HTML reads cleanly: no indentation from the markup, at most one blank line. */
export function tidyText(t: string): string {
  return t
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const AUTO_SUBJECT = /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|autoreply|auto:)/i;

/**
 * A HighLevel message as a Spiral OS message, or null when it isn't copied (ringless voicemail
 * drops, Instagram and Facebook messages, activity lines, anything still scheduled). Automated and
 * marketing emails keep their text; emails written by a person, or to Spiral NY, keep their HTML too.
 */
export function messageFrom(m: HlMessage): ImportedMessage | null {
  const channel = CHANNEL[m.messageType ?? ""];
  const at = m.dateAdded ? new Date(m.dateAdded) : null;
  if (!channel || !at || Number.isNaN(at.getTime()) || !m.id) return null;
  const direction = m.direction === "inbound" ? "in" : "out";
  const status: MessageStatus | null = direction === "in" ? "received" : outStatus(m.status);
  if (!status) return null;
  const source = m.source ?? null;
  const purpose: Purpose =
    direction === "in" ? "conversation" : source === "workflow" || source === "api" ? "automated" : source === "bulk_actions" || source === "campaign" ? "marketing" : "conversation";

  const raw = m.body ?? "";
  const html = channel === "email" && (/html/i.test(m.contentType ?? "") || /<[a-z][\s\S]*>/i.test(raw));
  const text = html ? tidyText(htmlToText(raw)) : raw.replace(/\r\n?/g, "\n").trim();
  const subject = channel === "email" ? (m.subject ?? m.meta?.email?.subject ?? null)?.trim() || null : null;
  const from = channel === "email" ? parseAddress(m.from ?? undefined) : null;
  const toRaw = Array.isArray(m.to) ? m.to[0] : m.to;
  const to = channel === "email" ? parseAddress(toRaw ?? undefined) : null;
  const seconds = Number(m.meta?.callDuration);
  return {
    providerId: m.id,
    channel,
    direction,
    status,
    providerStatus: m.status ?? null,
    purpose,
    at,
    fromAddress: from?.address ?? null,
    fromName: from?.name ?? null,
    toAddress: to?.address ?? null,
    subject,
    bodyText: channel === "call" ? null : text || null,
    bodyHtml: html && purpose === "conversation" ? raw : null,
    snippet: channel === "call" ? null : snippetOf(direction === "in" && channel === "email" ? newPart(text) || text : text) || null,
    threadKey: channel === "email" ? (m.threadId ?? null) : null,
    hlUserId: m.userId ?? null,
    callSeconds: channel === "call" && Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds) : null,
    callResult: channel === "call" ? callResult(m.meta?.callStatus) : null,
    isAutoReply: direction === "in" && channel === "email" && Boolean(subject && AUTO_SUBJECT.test(subject)),
    attachments: channel === "call" ? [] : (m.attachments ?? []).filter((u) => typeof u === "string" && /^https:\/\//.test(u)),
    recorded: channel === "call" && (m.attachments ?? []).length > 0,
  };
}

/** HighLevel's appointment workflow emails ("✅ Appointment Confirmed", "Your Appointment is in 1 Hour"). */
const APPOINTMENT_EMAIL = /\bappointment\b/i;

/** What one message tells about the contact (for reasons and placement). */
export function factsFromMessage(m: ImportedMessage, stopReply: boolean): Facts {
  const at = m.at.toISOString();
  if (m.direction === "out" && m.purpose === "automated" && m.channel === "email" && m.subject && APPOINTMENT_EMAIL.test(m.subject)) return { booked: at };
  if (m.direction === "in") {
    if (m.isAutoReply) return {};
    if (stopReply) return {}; // a STOP reply isn't reaching out
    // Emails to Spiral NY alone don't make a lead (vendors and spam write in too).
    return m.channel === "email" ? { lastMail: at } : { lastIn: at };
  }
  // The team's own messages and calls; automations and newsletters don't count. Only one that
  // reached them is contact (as in Spiral OS: a connected call, a text or email that didn't fail).
  if (m.purpose !== "conversation") return {};
  return reachedThem(m) ? { firstOut: at, lastOut: at } : { tried: at };
}

/** A message or call the team sent by hand that reached the person: it counts as contact. */
export const reachedThem = (m: Pick<ImportedMessage, "direction" | "purpose" | "status" | "channel" | "callResult">) =>
  m.direction === "out" && m.purpose === "conversation" && m.status !== "failed" && (m.channel !== "call" || m.callResult === "answered");

/** Whether an inbound HighLevel email counts as their reply (for "last contact" and unread replies). */
export const isTheirReply = (m: ImportedMessage) => m.direction === "in" && !m.isAutoReply;

/** A stored phone for a people row from HighLevel's E.164 (re-exported for the store). */
export { toStoredPhone };
