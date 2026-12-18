/**
 * An automation in plain words, for Settings and the lead record ("When someone finishes a sign-up
 * form", "Wait 2 hours", "Email “You're Almost There!”"). Client-safe.
 */
import { STAGES } from "@/lib/leads/types";
import { chipName, tokenize } from "@/lib/tokens";
import { EXITS, startsOf, type Condition, type Definition, type Start, type Step } from "./definition";

const STAGE_WORDS: Record<string, string> = Object.fromEntries(STAGES.map((s) => [s.key, s.label]));

const list = (xs: string[], joiner = "or") => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} ${joiner} ${xs.at(-1)}` : (xs[0] ?? ""));
const quote = (s: string) => `“${s}”`;

const NAMES: Record<string, string> = {
  first_name: "first name",
  last_name: "last name",
  full_name: "full name",
  name: "full name",
  email: "email address",
  phone: "phone number",
  plan: "plan",
  my_first_name: "your first name",
  my_name: "your name",
  appointment_date: "meeting day",
  appointment_time: "meeting time",
  appointment_place: "meeting place",
  form_name: "form name",
  form_page: "the page they filled the form on",
  onboarding_link: "their Welcome form link",
};

/** "contact.first_name" (HighLevel's spelling) reads like "first_name". */
export const blankName = (raw: string) => {
  const k = raw.toLowerCase().replace(/^contact\./, "").replace(/^user\./, "my_");
  return NAMES[k === "firstname" ? "first_name" : k === "lastname" ? "last_name" : k] ?? raw;
};

/** A field's short name, as its chip shows it ("First name"); HighLevel's spellings read the same. */
export const fieldName = (raw: string) => chipName(raw) ?? blankName(raw);

/**
 * At most `max` characters as they read (a field counts as its name), never cutting a field in two.
 * Fields stay in their {{…}} form: `StepWords` (components/automations/step-words.tsx) draws them as
 * the editor's chips, so a step never reads "[first name]" or {{first_name}}.
 */
function clip(s: string, max: number): string {
  const parts = tokenize(s, { links: false });
  const length = parts.reduce((n, p) => n + (p.type === "field" ? fieldName(p.key).length : p.end - p.start), 0);
  if (length <= max + 1) return s;
  let out = "";
  let shown = 0;
  for (const p of parts) {
    const words = p.type === "field" ? fieldName(p.key) : s.slice(p.start, p.end);
    if (shown + words.length > max) {
      // Whole characters only: never half an emoji (a lone surrogate draws as a broken box).
      if (p.type !== "field") out += wholeChars(words, max - shown);
      break;
    }
    out += s.slice(p.start, p.end);
    shown += words.length;
  }
  return `${out.trimEnd()}…`;
}

/** The first `n` UTF-16 units of `s`, one fewer when the cut would split a character in two. */
function wholeChars(s: string, n: number): string {
  const cut = s.slice(0, n);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

function minutesWords(m: number): string {
  const a = Math.abs(m);
  if (a % 1440 === 0) return `${a / 1440} ${a === 1440 ? "day" : "days"}`;
  if (a % 60 === 0) return `${a / 60} ${a === 60 ? "hour" : "hours"}`;
  return `${a} ${a === 1 ? "minute" : "minutes"}`;
}

/** A task's due day as the step panel's choices say it: "the same day", "the next day", "3 days later". */
const dueWords = (days: number) => (days === 0 ? "the same day" : days === 1 ? "the next day" : `${days} days later`);

const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};

export function describeCondition(c: Condition): string {
  if ("hasTag" in c) return `they have the tag ${quote(c.hasTag)}`;
  if ("stageIs" in c) return `they're in ${list(c.stageIs.map((s) => STAGE_WORDS[s] ?? s))}`;
  if ("planIs" in c) return `their plan is ${list(c.planIs)}`;
  if ("kindIs" in c) return c.kindIs === "agent" ? "they're a Spiral NY agent" : "they're a lead, not an agent";
  if ("hasEmail" in c) return "they have an email address";
  if ("hasPhone" in c) return "they have a mobile number";
  if ("hasLicense" in c) return "they have a license number";
  if ("contextIs" in c)
    return c.contextIs.key === "tag" ? `it started with the tag ${list([c.contextIs.equals].flat().map(quote))}` : `the ${c.contextIs.key} is ${list([c.contextIs.equals].flat())}`;
  // A group inside a group says where it starts and ends ("… or both A and B"), so "A or B and C" never
  // reads two ways.
  if ("all" in c) return list(c.all.map((p) => ("any" in p && p.any.length > 1 ? `either ${describeCondition(p)}` : describeCondition(p))), "and");
  if ("any" in c) {
    const parts = c.any.map((p) => ("all" in p && p.all.length > 1 ? `${p.all.length === 2 ? "both" : "all of"} ${describeCondition(p)}` : describeCondition(p)));
    return parts.length > 1 && parts.some((t, i) => t !== describeCondition(c.any[i])) ? `${parts.slice(0, -1).join(", ")}, or ${parts.at(-1)}` : list(parts);
  }
  if ("contextIs" in c.not && c.not.contextIs.key === "tag") return `it didn't start with the tag ${list([c.not.contextIs.equals].flat().map(quote))}`;
  return `not (${describeCondition(c.not)})`;
}

/** One way it starts, as the end of "When …": "someone is tagged “park license”". */
function describeStart(t: Start): string {
  const m = t.match ?? {};
  const v = (k: string) => [m[k]].flat().filter(Boolean) as string[];
  let base: string;
  switch (t.event) {
    case "lead.created":
      base = v("via").length ? `a new lead comes in from ${list(v("via").map((x) => (x === "website" ? "the website" : x === "phone" ? "a text" : x === "manual" ? "the team" : x)))}` : "a new lead comes in";
      break;
    case "form.submitted": {
      const unfinished = v("entryType").includes("abandoned");
      const kind = v("formKind").includes("contact") ? "the contact form" : v("formKind").includes("signup") ? "a sign-up form" : "a form";
      base = unfinished ? `someone starts ${kind} on spiralny.com and doesn't finish` : `someone ${v("entryType").includes("complete") ? "finishes" : "sends"} ${kind} on spiralny.com`;
      break;
    }
    case "tag.added":
      base = v("tag").length ? `someone is tagged ${list(v("tag").map(quote))}` : "someone is tagged";
      break;
    case "tag.removed":
      base = v("tag").length ? `the tag ${list(v("tag").map(quote))} comes off` : "a tag comes off";
      break;
    case "stage.changed":
      base = v("to").length ? `a lead moves to ${list(v("to").map((s) => STAGE_WORDS[s] ?? s))}` : "a lead moves stage";
      break;
    case "message.received":
      base = "a lead texts or emails";
      break;
    case "contact.made":
      base = "someone on the team reaches a lead";
      break;
    case "appointment.booked":
      base = "a meeting is booked";
      break;
    case "appointment.changed":
      base = "a meeting moves";
      break;
    case "appointment.canceled":
      base = "a meeting is canceled";
      break;
    case "opted_out":
      base = "someone opts out";
      break;
    case "lead.removed":
      base = "a lead is removed";
      break;
  }
  return base;
}

/** Every way it starts, then its "only if", which holds whichever way it starts. */
export function describeTrigger(d: Pick<Definition, "trigger" | "also">): string {
  const starts = startsOf(d).map(describeStart);
  const only = d.trigger.when ? describeCondition(d.trigger.when) : null;
  const tail = !only ? "" : starts.length === 1 ? `, and ${only}` : `, and ${starts.length === 2 ? "either" : "whichever"} way only if ${only}`;
  return `When ${starts.join(", or when ")}${tail}`;
}

export const describeExits = (d: Pick<Definition, "exits">) => d.exits.map((x) => EXITS[x]);

export type DescribedStep = { id: string; text: string; kind: "send" | "wait" | "if" | "change" | "end"; then?: DescribedStep[]; else?: DescribedStep[] };

export function describeStep(s: Step): DescribedStep {
  switch (s.type) {
    case "email":
      return {
        id: s.id,
        kind: "send",
        text: `${s.purpose === "marketing" ? "Email (with unsubscribe)" : "Email"} ${quote(s.subject)}${s.attachments?.length ? `, with ${s.attachments.length === 1 ? "a file" : `${s.attachments.length} files`}` : ""}`,
      };
    case "text":
      return { id: s.id, kind: "send", text: `Text ${quote(clip(s.body, 89))}${s.quietHours === "skip" ? " (skipped at night)" : ""}` };
    case "alert":
      return { id: s.id, kind: "send", text: "Text the team (the person it's assigned to, or everyone)" };
    case "wait": {
      const parts = [s.days ? minutesWords(s.days * 1440) : "", s.hours ? minutesWords(s.hours * 60) : "", s.minutes ? minutesWords(s.minutes) : ""].filter(Boolean);
      const length = parts.length ? `Wait ${list(parts, "and")}` : "Wait";
      return { id: s.id, kind: "wait", text: s.at ? `${parts.length ? `${length}, until` : "Wait until"} ${clock(s.at)}` : length };
    }
    case "before_appointment":
      return {
        id: s.id,
        kind: "wait",
        // "after the meeting starts", as the panel says it: the minutes count from its start, never its end.
        text: s.minutes === 0 ? "Wait until the meeting starts" : `Wait until ${minutesWords(s.minutes)} ${s.minutes > 0 ? "before the meeting" : "after the meeting starts"}`,
      };
    case "if":
      return { id: s.id, kind: "if", text: s.when ? `If ${describeCondition(s.when)}` : "If … (nothing to check yet)", then: (s.then ?? []).map(describeStep), else: s.else?.length ? s.else.map(describeStep) : undefined };
    case "add_tag":
      return { id: s.id, kind: "change", text: `Add the tag ${quote(s.tag)}` };
    case "remove_tag":
      return { id: s.id, kind: "change", text: `Take off the tag ${quote(s.tag)}` };
    case "stage":
      return { id: s.id, kind: "change", text: `Move them to ${STAGE_WORDS[s.to] ?? s.to}${s.onlyFrom ? ` (only from ${list(s.onlyFrom.map((x) => STAGE_WORDS[x] ?? x))})` : ""}` };
    case "task":
      return { id: s.id, kind: "change", text: `Add the task ${quote(s.title)}${s.dueInDays !== undefined ? `, due ${dueWords(s.dueInDays)}` : ""}` };
    case "end":
      return { id: s.id, kind: "end", text: "Stop here" };
  }
}

/** The first send step's words, for "then: Email “…”" after a wait. */
export function stepLabel(steps: Step[], id: string): string | null {
  for (const s of steps) {
    if (s.id === id) return describeStep(s).text;
    if (s.type === "if") {
      const found = stepLabel(s.then, id) ?? stepLabel(s.else ?? [], id);
      if (found) return found;
    }
  }
  return null;
}
