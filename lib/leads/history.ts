/**
 * A lead's history, newest first, in plain words (each line reads "<who> <what>"): what the team did in Leads (lead_events), the
 * forms they filled on the website (form_entries) and what cold email did (instantly_leads).
 */
import {
  CONTACT_CHANNELS,
  FIELD_LABELS,
  OUTCOME_LABELS,
  PLAN_LABELS,
  sourceLabel,
  STATE_LABELS,
  stageLabel,
  type ContactChannel,
  type ContactOutcome,
  type EditableField,
  type HistoryItem,
  type Plan,
  type Stage,
  type UsState,
} from "./types";
import { todayIn } from "@/lib/analytics/range";
import { dayInWords, timeOfDay } from "./format";

export type EventRow = {
  id: string;
  at: Date | string;
  actor_id: string | null;
  actor_name: string | null;
  kind: string;
  data: Record<string, unknown>;
};
export type FormRow = {
  id: string;
  received_at: Date | string;
  form_name: string | null;
  entry_type: "complete" | "abandoned";
  plan: string | null;
  amount_cents: number | null;
  page_url: string | null;
};
/** A sent or received email, text or call, for one line in the history (the conversation shows the words). */
export type MessageRow = {
  id: string;
  channel: "email" | "sms" | "call";
  direction: "in" | "out";
  at: Date | string;
  subject: string | null;
  sender_id: string | null;
  sender_name: string | null;
  purpose: string;
  provider: string | null;
  from_name?: string | null;
  /** Sent as info@ from Gmail itself, read back from Sent (`0029_sent_outside.sql`). */
  sent_outside?: boolean;
  call_seconds?: number | null;
  call_result?: string | null;
};
/** A form filled in HighLevel, with its answers (never a password: those are never stored). */
export type HighLevelFormRow = {
  id: string;
  form_name: string | null;
  submitted_at: Date | string;
  answers: { label: string; value?: string; file?: { id?: string; url?: string; name: string } }[];
};
export type AppointmentRow = { id: string; title: string | null; starts_at: Date | string; status: string };
export type InstantlyRow = {
  campaign_id: string;
  campaign_name: string | null;
  created_at: Date | string | null;
  last_contact_at: Date | string | null;
  last_reply_at: Date | string | null;
  interest_status: string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : null);
/** The New York day something happened (a moved task's day is worded against it). */
const dayOf = (at: Date | string) => todayIn("America/New_York", new Date(at));
const money = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** A field's value as the team would say it. */
export function fieldValue(field: EditableField, value: unknown): string | null {
  const v = str(value);
  if (!v) return null;
  if (field === "plan") return PLAN_LABELS[v as Plan] ?? v;
  if (field === "state") return STATE_LABELS[v as UsState] ?? v;
  if (field === "source") return sourceLabel(v);
  return v;
}

function eventText(e: EventRow): { text: string; kind: HistoryItem["kind"] } | null {
  const d = e.data ?? {};
  switch (e.kind) {
    case "created":
      if (d.via === "website") return { text: "added them to Leads when they filled a form on the website", kind: "other" };
      if (d.via === "phone") return { text: "added them to Leads when they texted Spiral NY", kind: "other" };
      return { text: "added this lead", kind: "other" };
    case "stage": {
      const from = stageLabel(d.from as Stage);
      const to = stageLabel(d.to as Stage);
      if (d.reason === "signed_up") return { text: `moved them to ${to} when they signed up on the website`, kind: "stage" };
      if (d.reason === "contact") return { text: `moved them from ${from} to ${to} with the first contact`, kind: "stage" };
      if (d.reason === "message") return { text: `moved them from ${from} to ${to} with the first message`, kind: "stage" };
      if (d.reason === "highlevel") return { text: `moved them to ${to}${str(d.why) ? `: ${str(d.why)}` : " (from HighLevel)"}`, kind: "stage" };
      if (d.reason === "highlevel_message") return { text: `moved them from ${from} to ${to} with a message sent from HighLevel`, kind: "stage" };
      if (d.reason === "gmail_reply") return { text: `moved them from ${from} to ${to} with a reply sent from Gmail`, kind: "stage" };
      if (d.reason === "automation") return { text: `moved them from ${from} to ${to} (automation “${str(d.automation) ?? ""}”)`, kind: "stage" };
      return { text: `moved them from ${from} to ${to}`, kind: "stage" };
    }
    case "field": {
      if (typeof d.field === "string" && d.field.startsWith("fields.")) {
        // A custom field: its label as named in Settings, long values shortened.
        const label = str(d.label) ?? d.field.slice(7);
        const short = (v: unknown) => {
          const s = str(v);
          return s && s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s;
        };
        const to = short(d.to);
        const from = short(d.from);
        if (!to) return { text: `cleared ${label}`, kind: "edit" };
        return { text: from ? `changed ${label} from “${from}” to “${to}”` : `set ${label} to “${to}”`, kind: "edit" };
      }
      const field = d.field as EditableField;
      const label = (FIELD_LABELS[field] ?? String(field)).toLowerCase();
      const from = fieldValue(field, d.from);
      const to = fieldValue(field, d.to);
      if (!to) return { text: `cleared the ${label}`, kind: "edit" };
      const via = str(d.via) ? ` from ${str(d.via)}` : "";
      return { text: from ? `changed the ${label} from ${from} to ${to}${via}` : `set the ${label} to ${to}${via}`, kind: "edit" };
    }
    case "contact": {
      const channel = CONTACT_CHANNELS.find((c) => c.key === (d.channel as ContactChannel));
      const outcome = OUTCOME_LABELS[d.outcome as ContactOutcome];
      const verb = channel?.key === "call" ? "called" : channel?.key === "text" ? "texted" : "emailed";
      return { text: outcome && d.outcome !== "sent" ? `${verb}: ${outcome.toLowerCase()}` : verb, kind: "contact" };
    }
    case "note":
      return { text: "added a note", kind: "note" };
    case "note_edited":
      return { text: "edited a note", kind: "note" };
    case "note_deleted":
      return { text: "deleted a note", kind: "note" };
    case "task_added":
      return { text: `added a task: ${str(d.title) ?? "a task"}${str(d.automation) ? ` (automation “${str(d.automation)}”)` : ""}`, kind: "task" };
    case "task_done":
      return { text: `finished a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "task_reopened":
      return { text: `reopened a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "task_deleted":
      return { text: `deleted a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "task_edited": {
      const title = str(d.title) ?? "a task";
      // Only the day moved: say where to. Anything else: "changed".
      if ("dueOn" in d && !("was" in d) && !("toName" in d)) {
        const on = str(d.dueOn);
        if (!on) return { text: `took the due date off a task: ${title}`, kind: "task" };
        const at = str(d.dueTime) ? `, ${timeOfDay(str(d.dueTime)!)}` : "";
        return { text: `moved a task to ${dayInWords(on, dayOf(e.at))}${at}: ${title}`, kind: "task" };
      }
      return { text: str(d.was) ? `changed a task from “${str(d.was)}” to “${title}”` : `changed a task: ${title}`, kind: "task" };
    }
    case "assigned":
      return { text: str(d.toName) ? `assigned them to ${str(d.toName)}` : "took the assignment off", kind: "edit" };
    case "tag_added":
      return { text: `tagged them “${str(d.tag) ?? "a tag"}”${str(d.automation) ? ` (automation “${str(d.automation)}”)` : ""}`, kind: "edit" };
    case "tag_removed":
      return { text: `took off the tag “${str(d.tag) ?? "a tag"}”`, kind: "edit" };
    case "opted_out": {
      const what = d.channel === "email" ? "emails" : d.channel === "call" ? "calls" : "texts";
      const why =
        d.reason === "stop"
          ? " (they replied STOP)"
          : d.reason === "unsubscribed"
            ? " (they unsubscribed)"
            : d.reason === "bounced"
              ? " (an email bounced)"
              : d.reason === "imported"
                ? " (do not disturb in HighLevel)"
                : "";
      return { text: `stopped ${what} to them${why}`, kind: "edit" };
    }
    case "opted_in": {
      const what = d.channel === "email" ? "emails" : d.channel === "call" ? "calls" : "texts";
      if (d.via === "highlevel") return { text: `started ${what} to them again (HighLevel no longer blocks them)`, kind: "edit" };
      return { text: d.via === "text" ? `started ${what} again (they texted START)` : `started ${what} to them again`, kind: "edit" };
    }
    case "automation_started":
      return { text: `started the automation “${str(d.automation) ?? "an automation"}”`, kind: "other" };
    case "automation_ended": {
      const name = `“${str(d.automation) ?? "an automation"}”`;
      if (d.status === "done") return { text: `finished the automation ${name}${str(d.reason) ? ` (${str(d.reason)})` : ""}`, kind: "other" };
      if (d.status === "failed") return { text: `stopped the automation ${name}: a step kept failing`, kind: "other" };
      return { text: `stopped the automation ${name}${str(d.reason) ? `: ${str(d.reason)}` : ""}`, kind: "other" };
    }
    case "imported": {
      if (d.matched) return { text: "matched them with their HighLevel contact and added its history", kind: "other" };
      const since = str(d.addedAt) ? ` (in HighLevel since ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }).format(new Date(str(d.addedAt)!))})` : "";
      const stage = str(d.stage) ? ` into ${stageLabel(d.stage as Stage)}${str(d.why) ? `: ${str(d.why)}` : ""}` : "";
      return { text: `brought them over from HighLevel${since}${stage}`, kind: "other" };
    }
    case "removed":
      return { text: "removed them from Leads", kind: "other" };
    case "restored":
      return { text: "put them back on the board", kind: "other" };
    default:
      return null;
  }
}

/** "the 100% commission form", or "the Commission Form" when the form's name already says it. */
function formLabel(name: string | null): string {
  if (!name) return "a sign-up form";
  return /\bform$/i.test(name.trim()) ? `the ${name.trim()}` : `the ${name.trim()} form`;
}

function formText(f: FormRow, tries: number): string {
  const form = formLabel(f.form_name);
  if (f.entry_type === "abandoned") return tries > 1 ? `started ${form} ${tries} times but didn't finish` : `started ${form} but didn't finish`;
  const paid = f.amount_cents ? ` and paid ${money(f.amount_cents)}` : "";
  return `signed up through ${form}${f.plan ? ` (${f.plan})` : ""}${paid}`;
}

/**
 * WPForms saves an unfinished entry again every time the person changes a field, so one visit can
 * leave several. Unfinished entries of the same form within two hours of each other read as one
 * line (with how many tries), at the time of the last one.
 */
function collapseForms(forms: FormRow[]): { f: FormRow; tries: number }[] {
  const ordered = [...forms].sort((a, b) => new Date(a.received_at).getTime() - new Date(b.received_at).getTime());
  const out: { f: FormRow; tries: number }[] = [];
  for (const f of ordered) {
    const last = out.at(-1);
    const close = last && new Date(f.received_at).getTime() - new Date(last.f.received_at).getTime() < 2 * 3600_000;
    if (last && close && f.entry_type === "abandoned" && last.f.entry_type === "abandoned" && f.form_name === last.f.form_name) {
      out[out.length - 1] = { f, tries: last.tries + 1 };
    } else out.push({ f, tries: 1 });
  }
  return out;
}

/** "2 min", "45 s": a call's length for one history line. */
const callFor = (seconds: number | null | undefined) =>
  !seconds || seconds <= 0 ? "" : seconds >= 60 ? ` (${Math.round(seconds / 60)} min)` : ` (${seconds} s)`;

function callText(m: MessageRow): string {
  const missed = m.call_result && m.call_result !== "answered";
  if (m.direction === "in") return missed ? (m.call_result === "voicemail" ? "called; it went to voicemail" : "called and missed the team") : `called${callFor(m.call_seconds)}`;
  return missed ? (m.call_result === "voicemail" ? "called them and left a voicemail" : "called them: no answer") : `called them${callFor(m.call_seconds)}`;
}

export function buildHistory(input: {
  events: EventRow[];
  forms: FormRow[];
  instantly: InstantlyRow[];
  messages?: MessageRow[];
  highLevelForms?: HighLevelFormRow[];
  /** Forms sent through Spiral OS's own pages (lib/forms), same shape as HighLevel's. */
  formEntries?: HighLevelFormRow[];
  appointments?: AppointmentRow[];
  actorName: (actorId: string | null, name: string | null) => string;
  moment: (at: Date | string) => string;
  now?: Date;
}): HistoryItem[] {
  const items: HistoryItem[] = [];
  const automatedKeys = new Set<string>();
  const push = (key: string, at: Date | string, actor: string, text: string, kind: HistoryItem["kind"], from?: string, extra: Partial<HistoryItem> = {}) =>
    items.push({ key, at: new Date(at).toISOString(), when: input.moment(at), actor, text, kind, ...(from ? { from } : {}), ...extra });

  for (const e of input.events) {
    const t = eventText(e);
    if (t) push(`e${e.id}`, e.at, input.actorName(e.actor_id, e.actor_name), t.text, t.kind);
  }
  for (const { f, tries } of collapseForms(input.forms)) push(`f${f.id}`, f.received_at, "They", formText(f, tries), "form", "Website form");
  for (const m of input.messages ?? []) {
    const about = m.channel === "email" && m.subject ? `: “${m.subject}”` : "";
    const hl = m.provider === "highlevel" ? "HighLevel" : undefined;
    const kind: HistoryItem["kind"] = m.channel === "email" ? "email" : "contact";
    if (m.direction === "in") {
      push(`m${m.id}`, m.at, "They", m.channel === "email" ? `emailed${about}` : m.channel === "call" ? callText(m) : "texted", kind, hl);
      continue;
    }
    const fromGmail = m.direction === "out" && Boolean(m.sent_outside);
    const automated = m.purpose !== "conversation";
    const who = m.sender_id
      ? input.actorName(m.sender_id, m.sender_name)
      : fromGmail
        ? "Spiral NY"
        : hl
          ? automated
            ? "HighLevel"
            : (m.from_name ?? "Spiral NY")
          : "Spiral OS";
    const via = fromGmail ? " from Gmail" : "";
    const verb = m.channel === "email" ? `emailed them${via}${about}` : m.channel === "call" ? callText(m) : `texted them${via}`;
    // "HighLevel emailed them" needs no "from HighLevel" after it.
    push(`m${m.id}`, m.at, who, verb, kind, who === "HighLevel" ? undefined : hl);
    if (automated && m.channel === "email") automatedKeys.add(`m${m.id}`);
  }
  for (const [list, source] of [
    [input.highLevelForms ?? [], "HighLevel"],
    [input.formEntries ?? [], undefined],
  ] as const) {
    for (const f of list) {
      const answers = f.answers.filter((a) => a.value || a.file?.id).map((a) => ({ label: a.label, ...(a.value ? { value: a.value } : {}), ...(a.file?.id ? { file: { id: a.file.id, name: a.file.name } } : {}) }));
      push(`${source ? "h" : "e"}${f.id}`, f.submitted_at, "They", source ? `filled ${formLabel(f.form_name)}` : `sent ${formLabel(f.form_name)}`, "form", source, answers.length ? { answers } : {});
    }
  }
  const now = input.now?.getTime() ?? Date.now();
  for (const a of input.appointments ?? []) {
    if (new Date(a.starts_at).getTime() > now) continue; // still to come: the Appointments list shows it
    const title = a.title ? ` (“${a.title}”)` : "";
    const text =
      a.status === "canceled" ? `had a meeting canceled${title}` : a.status === "no_show" ? `missed a meeting${title}` : `met with the team${title}`;
    push(`a${a.id}`, a.starts_at, "They", text, "contact");
  }
  for (const i of input.instantly) {
    const campaign = i.campaign_name ? `“${i.campaign_name}”` : "a campaign";
    if (i.created_at) push(`i${i.campaign_id}a`, i.created_at, "Instantly", `added them to the cold email campaign ${campaign}`, "email", "Instantly");
    if (i.last_contact_at) push(`i${i.campaign_id}c`, i.last_contact_at, "Instantly", `sent them the latest cold email in ${campaign}`, "email", "Instantly");
    if (i.last_reply_at) {
      const interest = i.interest_status ? ` (marked ${i.interest_status.toLowerCase()} in Instantly)` : "";
      push(`i${i.campaign_id}r`, i.last_reply_at, "They", `replied to a cold email${interest}`, "email", "Instantly");
    }
  }
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return foldAutomated(items, automatedKeys);
}

/** This many automated emails in a row read as one history line. */
const FOLD_AT = 3;

/**
 * Runs of automated emails (a HighLevel drip, appointment reminders) as one line: "HighLevel sent
 * them 4 automated emails, like “Your Appointment is in 1 Hour!”", at the time of the latest.
 */
function foldAutomated(items: HistoryItem[], automated: Set<string>): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (let i = 0; i < items.length; ) {
    let j = i;
    while (j < items.length && automated.has(items[j].key) && items[j].actor === items[i].actor) j++;
    if (j - i >= FOLD_AT) {
      const run = items.slice(i, j);
      const subjects = [...new Set(run.map((r) => /: “(.+)”$/.exec(r.text)?.[1]).filter(Boolean))];
      const like = subjects.length ? `, like “${subjects[0]}”${subjects.length > 1 ? ` and “${subjects[1]}”` : ""}` : "";
      out.push({ ...run[0], key: `${run[0].key}-run`, text: `sent them ${run.length} automated emails${like}` });
      i = j;
    } else {
      if (j === i) j = i + 1;
      out.push(...items.slice(i, j));
      i = j;
    }
  }
  return out;
}
