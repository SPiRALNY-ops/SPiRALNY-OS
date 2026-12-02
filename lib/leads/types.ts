/**
 * Leads: shared names, labels and shapes (used on the server and in the browser).
 * Stage names are the Plan of Action's (2026-11-19).
 */
import type { Plan } from "@/lib/plans";
import type { Stage } from "@/lib/people";

export type { Stage } from "@/lib/people";
export { PLANS, type Plan } from "@/lib/plans";

export const STAGES: { key: Stage; label: string; open: boolean }[] = [
  { key: "new", label: "New", open: true },
  { key: "contacted", label: "Contacted", open: true },
  { key: "thinking", label: "Thinking it over", open: true },
  { key: "getting_license", label: "Getting their license", open: true },
  { key: "signed", label: "Signed", open: false },
  { key: "not_interested", label: "Not interested", open: false },
];
export const STAGE_KEYS = STAGES.map((s) => s.key) as [Stage, ...Stage[]];
export const OPEN_STAGES = STAGES.filter((s) => s.open).map((s) => s.key);
export const stageLabel = (s: Stage) => STAGES.find((x) => x.key === s)?.label ?? s;

/** Sources the team can choose; anything else stored (website, lead_sheet) reads as "not known yet". */
export const LEAD_SOURCES = [
  { key: "google", label: "Google" },
  { key: "cold_email", label: "Cold email" },
  { key: "referral", label: "Referral" },
  { key: "unknown", label: "Not known yet" },
] as const;
export type LeadSourceKey = (typeof LEAD_SOURCES)[number]["key"];
export function leadSource(stored: string): LeadSourceKey {
  return stored === "google" || stored === "cold_email" || stored === "referral" ? stored : "unknown";
}
export const sourceLabel = (stored: string) => LEAD_SOURCES.find((s) => s.key === leadSource(stored))!.label;

export const STATES = ["NY", "GA"] as const;
export type UsState = (typeof STATES)[number];
export const STATE_LABELS: Record<UsState, string> = { NY: "New York", GA: "Georgia" };

export const PLAN_LABELS: Record<Plan, string> = {
  "100%": "100% plan",
  "90%": "90% plan",
  Referral: "Referral plan",
  "Park Your License": "Park Your License",
};

export const CONTACT_CHANNELS = [
  { key: "call", label: "Call", outcomes: ["talked", "no_answer", "left_message"] },
  { key: "text", label: "Text", outcomes: ["sent", "replied"] },
  { key: "email", label: "Email", outcomes: ["sent", "replied"] },
] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number]["key"];
export const CONTACT_OUTCOMES = ["talked", "no_answer", "left_message", "sent", "replied"] as const;
export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];
export const OUTCOME_LABELS: Record<ContactOutcome, string> = {
  talked: "Talked",
  no_answer: "No answer",
  left_message: "Left a voicemail",
  sent: "Sent",
  replied: "They replied",
};

/** Fields the team can edit on a lead. */
export const EDITABLE_FIELDS = ["full_name", "email", "phone", "license_number", "plan", "state", "source"] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export const FIELD_LABELS: Record<EditableField, string> = {
  full_name: "Name",
  email: "Email",
  phone: "Phone",
  license_number: "License number",
  plan: "Plan",
  state: "State",
  source: "Source",
};

export type Person = { id: string; name: string };

export type NextTask = { title: string; dueOn: string | null; due: "overdue" | "today" | "later" | "none"; label: string };

export type LeadCard = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  stage: Stage;
  plan: Plan | null;
  source: LeadSourceKey;
  state: UsState | null;
  assigned: Person | null;
  stageChangedAt: string;
  /** Calendar days in the current stage (New York), and the day it moved there, worded. */
  daysInStage: number;
  stageChangedLabel: string;
  firstSeenAt: string;
  /** "Today", "Yesterday", "Nov 28" — when they first appeared. */
  firstSeenLabel: string;
  lastContactedAt: string | null;
  lastContactedLabel: string | null;
  nextTask: NextTask | null;
};

export type Filters = {
  q: string;
  stage: Stage | null;
  plan: Plan | null;
  source: LeadSourceKey | null;
  state: UsState | null;
  /** A user id, "me" or "none". */
  assigned: string | null;
};

export const LIST_SORTS = [
  { key: "newest", label: "Newest first" },
  { key: "moved", label: "Recently moved" },
  { key: "contact", label: "Longest since contact" },
  { key: "name", label: "Name, A to Z" },
] as const;
export type ListSort = (typeof LIST_SORTS)[number]["key"];

export type BoardData = {
  counts: Record<Stage, number>;
  cards: Record<Stage, LeadCard[]>;
  total: number;
};

export type ListData = { rows: LeadCard[]; total: number };

export type Headline = {
  /** New leads nobody has logged a call, text or email for, counted since Leads went live. */
  waiting: number;
  since: string;
  open: Record<Stage, number>;
  dueToday: number;
  overdue: number;
  signedThisMonth: number;
  monthStart: string;
  today: string;
};

export type TaskItem = {
  id: string;
  title: string;
  dueOn: string | null;
  due: NextTask["due"];
  dueLabel: string;
  assigned: Person | null;
  done: { at: string; by: string; label: string } | null;
};

export type NoteItem = { id: string; body: string; author: string; mine: boolean; at: string; when: string; edited: boolean };

export type HistoryItem = {
  key: string;
  at: string;
  /** "Today, 3:05 PM", worded on the server. */
  when: string;
  /** Who did it: a person's name, "You", or "Spiral OS" for anything automatic. */
  actor: string;
  text: string;
  /** Where it came from when it isn't Spiral OS itself (the website form, Instantly). */
  from?: string;
  kind: "stage" | "contact" | "note" | "task" | "edit" | "form" | "email" | "other";
};

export type LeadRecord = {
  status: "ok" | "removed";
  card: LeadCard;
  licenseNumber: string | null;
  sourceDetail: string | null;
  origin: string;
  firstContactedAt: string | null;
  firstContactedLabel: string | null;
  removedAt: string | null;
  tasks: TaskItem[];
  notes: NoteItem[];
  tags: { id: string; name: string }[];
  history: HistoryItem[];
};

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; id?: string; code?: string };
