/**
 * The builder's words and choices: what can start an automation (and how to narrow it), the steps
 * a "+" offers, and the time choices. Client-safe.
 */
import { Bell, CalendarClock, CircleStop, Clock, GitBranch, ListTodo, Mail, MessageSquareText, MoveRight, Tag, TagsIcon, type LucideIcon } from "lucide-react";
import type { EventType, Step } from "@/lib/automations/definition";
import { STAGES } from "@/lib/leads/types";

export const EVENTS: { event: EventType; label: string }[] = [
  { event: "lead.created", label: "A new lead comes in" },
  { event: "form.submitted", label: "Someone sends a form" },
  { event: "tag.added", label: "A tag is added" },
  { event: "tag.removed", label: "A tag comes off" },
  { event: "stage.changed", label: "A lead moves stage" },
  { event: "message.received", label: "A lead texts, emails or calls" },
  { event: "contact.made", label: "Someone on the team reaches a lead" },
  { event: "appointment.booked", label: "A meeting is booked" },
  { event: "appointment.changed", label: "A meeting moves" },
  { event: "appointment.canceled", label: "A meeting is canceled" },
  { event: "opted_out", label: "Someone opts out" },
  { event: "lead.removed", label: "A lead is removed" },
];

export type MatchField = { key: string; label: string; kind: "choices"; choices: { value: string; label: string }[] } | { key: string; label: string; kind: "tag" };

const CHANNELS = [
  { value: "email", label: "Email" },
  { value: "sms", label: "Text" },
  { value: "call", label: "Call" },
];

/** What each start can be narrowed by (left empty: any). */
export const MATCH_FIELDS: Partial<Record<EventType, MatchField[]>> = {
  "lead.created": [
    {
      key: "via",
      label: "Came in through",
      kind: "choices",
      choices: [
        { value: "website", label: "A sign-up on the website" },
        { value: "contact_form", label: "The contact form" },
        { value: "form", label: "Another Spiral OS form" },
        { value: "phone", label: "A text or call" },
        { value: "manual", label: "Added by the team" },
      ],
    },
  ],
  "form.submitted": [
    {
      key: "formKind",
      label: "Which form",
      kind: "choices",
      choices: [
        { value: "signup", label: "A sign-up form on spiralny.com" },
        { value: "contact", label: "The contact form" },
        { value: "welcome", label: "A Welcome form" },
        { value: "custom", label: "Another form" },
      ],
    },
    {
      key: "entryType",
      label: "Sent in full, or started only",
      kind: "choices",
      choices: [
        { value: "complete", label: "Finished" },
        { value: "abandoned", label: "Started, not finished" },
      ],
    },
  ],
  "tag.added": [{ key: "tag", label: "The tag", kind: "tag" }],
  "tag.removed": [{ key: "tag", label: "The tag", kind: "tag" }],
  "stage.changed": [{ key: "to", label: "Moved to", kind: "choices", choices: STAGES.map((s) => ({ value: s.key, label: s.label })) }],
  "message.received": [{ key: "channel", label: "By", kind: "choices", choices: CHANNELS }],
  "contact.made": [{ key: "channel", label: "By", kind: "choices", choices: CHANNELS }],
  opted_out: [{ key: "channel", label: "Of", kind: "choices", choices: CHANNELS.slice(0, 2) }],
};

export { isMeetingEvent } from "@/lib/automations/definition";

export type StepChoice = { type: Step["type"]; label: string; hint: string; Icon: LucideIcon };

/** The "+" menu, in groups. */
export const STEP_GROUPS: { label: string; steps: StepChoice[] }[] = [
  {
    label: "Send",
    steps: [
      { type: "email", label: "Email", hint: "From info@, in Spiral NY's layout", Icon: Mail },
      { type: "text", label: "Text", hint: "From Spiral NY's number", Icon: MessageSquareText },
      { type: "alert", label: "Text the team", hint: "The assignee, or everyone", Icon: Bell },
    ],
  },
  {
    label: "Wait",
    steps: [
      // Not "Wait" again under the group "Wait".
      { type: "wait", label: "Wait a while", hint: "Minutes, hours, days or until a time", Icon: Clock },
      { type: "before_appointment", label: "Wait for the meeting", hint: "Before or after it", Icon: CalendarClock },
    ],
  },
  {
    label: "Decide",
    steps: [
      { type: "if", label: "If / otherwise", hint: "Two paths, by a check", Icon: GitBranch },
      { type: "end", label: "Stop", hint: "Nothing after this runs", Icon: CircleStop },
    ],
  },
  {
    label: "Change",
    steps: [
      { type: "add_tag", label: "Add a tag", hint: "", Icon: Tag },
      { type: "remove_tag", label: "Take off a tag", hint: "", Icon: TagsIcon },
      { type: "stage", label: "Move stage", hint: "", Icon: MoveRight },
      { type: "task", label: "Add a task", hint: "For whoever has the lead", Icon: ListTodo },
    ],
  },
];

export const STEP_ICON: Record<Step["type"], LucideIcon> = Object.fromEntries(STEP_GROUPS.flatMap((g) => g.steps.map((s) => [s.type, s.Icon]))) as Record<Step["type"], LucideIcon>;

/** "If it can't go on time": how late a send may still go. */
export const LATE_CHOICES = [
  { minutes: 10, label: "Within 10 minutes, or skip it" },
  { minutes: 60, label: "Within an hour, or skip it" },
  { minutes: 240, label: "Within 4 hours, or skip it" },
  { minutes: 1440, label: "Within a day, or skip it" },
  { minutes: 2880, label: "Within 2 days, or skip it" },
  { minutes: 4320, label: "Within 3 days, or skip it" },
];
