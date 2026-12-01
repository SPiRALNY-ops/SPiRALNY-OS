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
export type InstantlyRow = {
  campaign_id: string;
  campaign_name: string | null;
  created_at: Date | string | null;
  last_contact_at: Date | string | null;
  last_reply_at: Date | string | null;
  interest_status: string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : null);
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
      return d.via === "website"
        ? { text: "added them to Leads when they filled a form on the website", kind: "other" }
        : { text: "added this lead", kind: "other" };
    case "stage": {
      const from = stageLabel(d.from as Stage);
      const to = stageLabel(d.to as Stage);
      if (d.reason === "signed_up") return { text: `moved them to ${to} when they signed up on the website`, kind: "stage" };
      if (d.reason === "contact") return { text: `moved them from ${from} to ${to} with the first contact`, kind: "stage" };
      return { text: `moved them from ${from} to ${to}`, kind: "stage" };
    }
    case "field": {
      const field = d.field as EditableField;
      const label = (FIELD_LABELS[field] ?? String(field)).toLowerCase();
      const from = fieldValue(field, d.from);
      const to = fieldValue(field, d.to);
      if (!to) return { text: `cleared the ${label}`, kind: "edit" };
      return { text: from ? `changed the ${label} from ${from} to ${to}` : `set the ${label} to ${to}`, kind: "edit" };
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
      return { text: `added a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "task_done":
      return { text: `finished a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "task_reopened":
      return { text: `reopened a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "task_deleted":
      return { text: `deleted a task: ${str(d.title) ?? "a task"}`, kind: "task" };
    case "assigned":
      return { text: str(d.toName) ? `assigned them to ${str(d.toName)}` : "took the assignment off", kind: "edit" };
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

export function buildHistory(input: {
  events: EventRow[];
  forms: FormRow[];
  instantly: InstantlyRow[];
  actorName: (actorId: string | null, name: string | null) => string;
  moment: (at: Date | string) => string;
}): HistoryItem[] {
  const items: HistoryItem[] = [];
  const push = (key: string, at: Date | string, actor: string, text: string, kind: HistoryItem["kind"], from?: string) =>
    items.push({ key, at: new Date(at).toISOString(), when: input.moment(at), actor, text, kind, ...(from ? { from } : {}) });

  for (const e of input.events) {
    const t = eventText(e);
    if (t) push(`e${e.id}`, e.at, input.actorName(e.actor_id, e.actor_name), t.text, t.kind);
  }
  for (const { f, tries } of collapseForms(input.forms)) push(`f${f.id}`, f.received_at, "They", formText(f, tries), "form", "Website form");
  for (const i of input.instantly) {
    const campaign = i.campaign_name ? `“${i.campaign_name}”` : "a campaign";
    if (i.created_at) push(`i${i.campaign_id}a`, i.created_at, "Instantly", `added them to the cold email campaign ${campaign}`, "email", "Instantly");
    if (i.last_contact_at) push(`i${i.campaign_id}c`, i.last_contact_at, "Instantly", `sent them the latest cold email in ${campaign}`, "email", "Instantly");
    if (i.last_reply_at) {
      const interest = i.interest_status ? ` (marked ${i.interest_status.toLowerCase()} in Instantly)` : "";
      push(`i${i.campaign_id}r`, i.last_reply_at, "They", `replied to a cold email${interest}`, "email", "Instantly");
    }
  }
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
