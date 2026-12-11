/**
 * What every Leads action accepts. The browser can send anything to a Server Action, so each
 * action parses its input with these before touching the database.
 */
import { z } from "zod";
import { normalizePhone } from "@/lib/sources/wpforms-email";
import { CONTACT_CHANNELS, CONTACT_OUTCOMES, EDITABLE_FIELDS, LEAD_SOURCES, PLANS, STAGE_KEYS, STATES } from "./types";

const id = z.uuid();
/** Free text; empty or left out = null. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep it under ${max} characters.`)
    .optional()
    .nullable()
    .transform((v) => v || null);
/** A value that may be left blank: "", null or left out = null. */
/**
 * Blank (nothing, or only spaces) means "not known"; anything else must pass `schema`, and its own
 * words come back ("That phone number doesn't look right."), not a union's "Invalid input".
 */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? null : v), schema.nullable());

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: "That email doesn't look right." }));
export const phoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const digits = normalizePhone(v);
    if (!digits) {
      ctx.addIssue({ code: "custom", message: "That phone number doesn't look right." });
      return z.NEVER;
    }
    return digits;
  });

export const CreateLead = z
  .object({
    fullName: text(120),
    email: optional(emailSchema),
    phone: optional(phoneSchema),
    plan: optional(z.enum(PLANS)),
    state: optional(z.enum(STATES)),
    source: optional(z.enum(LEAD_SOURCES.map((s) => s.key) as [string, ...string[]])),
    note: text(5000),
    assignedTo: optional(id),
  })
  .refine((v) => v.email || v.phone, { message: "Add an email or a phone number, so we can reach them.", path: ["email"] });
export type CreateLeadInput = z.infer<typeof CreateLead>;

export const MoveStage = z.object({ id, from: z.enum(STAGE_KEYS), to: z.enum(STAGE_KEYS) });

/** One field at a time; the value is checked by the rule for that field. */
export const UpdateField = z.discriminatedUnion("field", [
  z.object({ id, field: z.literal("full_name"), value: text(120) }),
  z.object({ id, field: z.literal("email"), value: optional(emailSchema) }),
  z.object({ id, field: z.literal("phone"), value: optional(phoneSchema) }),
  z.object({ id, field: z.literal("license_number"), value: text(40) }),
  z.object({ id, field: z.literal("plan"), value: optional(z.enum(PLANS)) }),
  z.object({ id, field: z.literal("state"), value: optional(z.enum(STATES)) }),
  z.object({ id, field: z.literal("source"), value: z.enum(LEAD_SOURCES.map((s) => s.key) as [string, ...string[]]) }),
]);
export type UpdateFieldInput = z.infer<typeof UpdateField>;
export const FIELDS = EDITABLE_FIELDS;

export const LogContact = z
  .object({
    id,
    channel: z.enum(CONTACT_CHANNELS.map((c) => c.key) as [string, ...string[]]),
    outcome: z.enum(CONTACT_OUTCOMES),
  })
  .refine((v) => (CONTACT_CHANNELS.find((c) => c.key === v.channel)!.outcomes as readonly string[]).includes(v.outcome), {
    message: "That outcome doesn't fit this kind of contact.",
  });

export const AddNote = z.object({ id, body: z.string().trim().min(1, "Write something first.").max(5000) });
export const EditNote = z.object({ noteId: id, body: z.string().trim().min(1, "Write something first.").max(5000) });
export const NoteRef = z.object({ noteId: id });

const day = z.iso.date();
const taskFields = {
  title: z.string().trim().min(1, "Say what needs doing.").max(200),
  dueOn: optional(day),
  /** New York's clock, "16:00"; only with a day. */
  dueTime: optional(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time like 4:00 PM.")),
  assignedTo: optional(id),
};
const timeNeedsDay = (t: { dueTime: string | null; dueOn: string | null }) => !t.dueTime || Boolean(t.dueOn);
const needsDay = { message: "Pick a day for that time.", path: ["dueTime"] };
export const AddTask = z.object({ id, ...taskFields }).refine(timeNeedsDay, needsDay);
/** The whole task as the form shows it (words, day, time, who). */
export const EditTask = z.object({ taskId: id, ...taskFields }).refine(timeNeedsDay, needsDay);
/** "Tomorrow" / "Next week" from a task's menu: only the day changes (its time of day stays). */
export const MoveTask = z.object({ taskId: id, dueOn: day });
export const TaskRef = z.object({ taskId: id });

export const Assign = z.object({ id, userId: optional(id) });
export const LeadRef = z.object({ id });

// ---- Conversations -----------------------------------------------------------------------------

const channel = z.enum(["email", "sms"]);

export const SendMessage = z.object({
  id,
  channel,
  subject: text(200),
  body: z.string().max(20000, "That's too long to send.").default(""),
  templateId: optional(id),
  replyToId: optional(id),
  sendAt: optional(z.iso.datetime({ offset: true, message: "Pick a date and time." })),
  sendDuringQuietHours: z.boolean().default(false),
});
export const MessageRef = z.object({ messageId: id });
export const SetDone = z.object({ id, done: z.boolean() });
export const AddTag = z.object({ id, name: z.string().trim().min(1, "Name the tag.").max(60, "Keep a tag under 60 characters.") });
export const RemoveTag = z.object({ id, tagId: id });
export const SetOptOut = z.object({ id, channel, optedOut: z.boolean(), theyAsked: z.boolean().optional() });
export const SetCustomField = z.object({ id, key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), value: z.string().max(5000).nullable() });

// ---- Many leads at once (the list) ---------------------------------------------------------------

const ids = z.array(z.uuid()).min(1, "Choose some leads first.").max(500, "At most 500 at once.");
export const BulkMove = z.object({ items: z.array(z.object({ id: z.uuid(), from: z.enum(STAGE_KEYS), to: z.enum(STAGE_KEYS) })).min(1).max(500) });
export const BulkAssign = z.object({ ids, userId: z.uuid().nullable() });
export const BulkTag = z.object({ ids, name: z.string().trim().min(1, "Name the tag.").max(60), sure: z.boolean().optional() });
export const BulkUntag = z.object({ ids, name: z.string().trim().min(1, "Name the tag.").max(60) });
export const BulkIds = z.object({ ids });
