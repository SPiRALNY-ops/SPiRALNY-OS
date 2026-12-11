/**
 * Leads: shared names, labels and shapes (used on the server and in the browser).
 * Stage names are the Plan of Action's (2026-11-19).
 */
import type { Plan } from "@/lib/plans";
import type { Stage } from "@/lib/people";
import type { Attention, LastMessage } from "./attention";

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

/** How a lead came into Spiral OS (people.origin), for the board's "Came in through" filter. */
export const ORIGINS = [
  { key: "website", label: "The website", chip: "From the website" },
  { key: "highlevel", label: "HighLevel", chip: "From HighLevel" },
  { key: "phone", label: "A text to Spiral NY", chip: "Texted Spiral NY" },
  { key: "manual", label: "Added by hand", chip: "Added by hand" },
] as const;
export type OriginKey = (typeof ORIGINS)[number]["key"];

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

export type NextTask = { title: string; dueOn: string | null; dueTime: string | null; due: "overdue" | "today" | "later" | "none"; label: string };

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
  /** False when the only stage date is HighLevel's import (how long they've really been there isn't known). */
  stageKnown: boolean;
  firstSeenAt: string;
  /** "Today", "Yesterday", "Nov 28" — when they first appeared. */
  firstSeenLabel: string;
  lastContactedAt: string | null;
  lastContactedLabel: string | null;
  nextTask: NextTask | null;
  /** The newest message either way (email, text or call), or null before anyone wrote. */
  lastMessage: LastMessage | null;
  /** Their messages nobody has opened yet. */
  unread: number;
};

export type Filters = {
  q: string;
  stage: Stage | null;
  plan: Plan | null;
  source: LeadSourceKey | null;
  state: UsState | null;
  origin: OriginKey | null;
  /** Leads with this tag (its name; any case). */
  tag: string | null;
  /** A user id, "me" or "none". */
  assigned: string | null;
  /** One of the chips above the board: new and not contacted, an unread reply, a task due. */
  show: Attention | null;
};

export const LIST_SORTS = [
  { key: "newest", label: "Newest first" },
  { key: "due", label: "Task due first" },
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
  /** Leads with an open task due today or earlier (the "due" chip shows these leads). */
  due: number;
  /** Of those, leads with a task already late: an earlier day, or a time today that has passed. */
  overdue: number;
  /** Leads with a reply nobody has opened. */
  unread: number;
  /** Leads whose last word is theirs, waiting on Spiral NY (read or not). */
  needsReply: number;
  signedThisMonth: number;
  monthStart: string;
  today: string;
};

export type TaskItem = {
  id: string;
  title: string;
  dueOn: string | null;
  /** "16:00", New York's clock (null: any time that day). */
  dueTime: string | null;
  due: NextTask["due"];
  dueLabel: string;
  assigned: Person | null;
  done: { at: string; by: string; label: string } | null;
};

export type NoteItem = {
  id: string;
  body: string;
  author: string;
  mine: boolean;
  at: string;
  when: string;
  edited: boolean;
  /** Written somewhere else and copied in ("HighLevel"). */
  from?: string;
};

export type HistoryItem = {
  key: string;
  at: string;
  /** "Today, 3:05 PM", worded on the server. */
  when: string;
  /** Who did it: a person's name, "You", or "Spiral OS" for anything automatic. */
  actor: string;
  text: string;
  /** Where it came from when it isn't Spiral OS itself (the website form, Instantly, HighLevel). */
  from?: string;
  /** A form's answers, shown under the line on request. */
  answers?: { label: string; value?: string; file?: { id: string; name: string } }[];
  kind: "stage" | "contact" | "note" | "task" | "edit" | "form" | "email" | "other";
};

export type AppointmentItem = {
  id: string;
  title: string;
  calendar: string | null;
  /** "Thu, Dec 3, 2:00 PM", worded on the server. */
  when: string;
  at: string;
  minutes: number | null;
  status: "booked" | "confirmed" | "showed" | "no_show" | "canceled";
  upcoming: boolean;
  location: string | null;
  notes: string | null;
  from: string | null;
};

export type FileItem = { id: string; name: string; contentType: string; size: number; label: string | null; image: boolean; when: string };

export type LeadRecord = {
  status: "ok" | "removed";
  card: LeadCard;
  /** The name as kept (card.name is how it shows: an email or number when there's none, capitals unshouted). */
  fullName: string | null;
  licenseNumber: string | null;
  sourceDetail: string | null;
  origin: string;
  firstContactedAt: string | null;
  firstContactedLabel: string | null;
  removedAt: string | null;
  /** Their last word is theirs and nobody has answered (or said "No reply needed"). */
  needsReply: boolean;
  /** Something of theirs to mark unread (an email, text or call in; not an auto-reply). */
  theyWrote: boolean;
  tasks: TaskItem[];
  notes: NoteItem[];
  tags: { id: string; name: string }[];
  history: HistoryItem[];
  appointments: AppointmentItem[];
  files: FileItem[];
};

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; id?: string; code?: string; starts?: string[] };

/** A tag to pick, with the automations adding it starts (their mode now), so nobody starts one unawares. */
export type TagChoice = { id: string; name: string; people: number; starts: { name: string; mode: "off" | "test" | "on" }[] };
