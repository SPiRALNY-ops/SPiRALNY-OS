/**
 * What an automation is, as data: what starts it, what stops it, and its steps. The same shape the
 * visual builder (R6) edits. Checked with zod on publish, then compiled to a flat program the runner
 * walks with a step counter, so a run pinned to a version never depends on the tree's shape.
 * Client-safe: no database or network code.
 */
import { z } from "zod";
import { OWN_DOMAINS } from "@/lib/highlevel/rules";

/** Things that happen to a lead that an automation can start on (or stop on). */
export const EVENT_TYPES = [
  "lead.created", // { via: website | manual | phone | highlevel }
  "form.submitted", // { formName, formKind: signup | contact | other, entryType: complete | abandoned, plan }
  "tag.added", // { tag }
  "tag.removed", // { tag }
  "stage.changed", // { from, to, reason }
  "message.received", // { channel, messageId }: they wrote (not an automatic reply)
  "contact.made", // { channel }: someone on the team reached them by hand (a message, a logged call)
  "appointment.booked", // { appointmentId, startsAt }
  "appointment.changed", // { appointmentId, startsAt }
  "appointment.canceled", // { appointmentId }
  "opted_out", // { channel }
  "lead.removed", // {}
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const STAGES = ["new", "contacted", "thinking", "getting_license", "signed", "not_interested"] as const;
const PLANS = ["100%", "90%", "Referral", "Park Your License"] as const;

/** Reasons a run stops early, checked when they happen and again before every send. */
export const EXITS = {
  replied: "They reply",
  booked: "They book a meeting",
  signed: "They sign up",
  stage_left: "They move out of the stage they were in",
  contacted: "Someone on the team reaches them by hand",
  removed: "They're removed from Leads",
  opted_out: "They opt out",
  agent: "They become a Spiral NY agent",
} as const;
export type Exit = keyof typeof EXITS;

// ---------------------------------------------------------------------------------------------
// Conditions (for "if" steps and trigger filters)

export type Condition =
  | { hasTag: string }
  | { stageIs: (typeof STAGES)[number][] }
  | { planIs: (typeof PLANS)[number][] }
  | { kindIs: "lead" | "agent" }
  | { hasEmail: true }
  | { hasPhone: true }
  | { hasLicense: true }
  | { contextIs: { key: string; equals: string | string[] } }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ hasTag: z.string().trim().min(1).max(60) }).strict(),
    z.object({ stageIs: z.array(z.enum(STAGES)).min(1) }).strict(),
    z.object({ planIs: z.array(z.enum(PLANS)).min(1) }).strict(),
    z.object({ kindIs: z.enum(["lead", "agent"]) }).strict(),
    z.object({ hasEmail: z.literal(true) }).strict(),
    z.object({ hasPhone: z.literal(true) }).strict(),
    z.object({ hasLicense: z.literal(true) }).strict(),
    z.object({ contextIs: z.object({ key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), equals: z.union([z.string(), z.array(z.string()).min(1)]) }).strict() }).strict(),
    z.object({ all: z.array(ConditionSchema).min(1) }).strict(),
    z.object({ any: z.array(ConditionSchema).min(1) }).strict(),
    z.object({ not: ConditionSchema }).strict(),
  ]),
);

// ---------------------------------------------------------------------------------------------
// Steps

const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Step ids are short lower-case words.");
const text = (max: number) => z.string().trim().min(1).max(max);

/** A file's short name in a definition ("agreement"); the file itself is uploaded in the builder. */
const fileKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "A file's key is a short lower-case word.");

/** How many files an automation can name, and one email can carry. */
export const FILE_LIMITS = { perAutomation: 10, perEmail: 3 } as const;

/** How many addresses an email's replies can go to. */
export const REPLY_TO_MAX = 3;

/**
 * Why replies can't go to this address, in words, or null. Only Spiral NY's own addresses: a signed W-9
 * carries a tax ID, so a typo must never send it outside.
 */
export function replyAddressProblem(raw: string): string | null {
  const a = raw.trim().toLowerCase();
  if (!/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(a)) return `“${raw.trim()}” isn't an email address.`;
  if (!OWN_DOMAINS.includes(a.split("@")[1])) return `Replies can only go to Spiral NY's own addresses (@${OWN_DOMAINS[0]}), not ${a}.`;
  return null;
}

export type Step =
  | { id: string; type: "email"; subject: string; body: string; maxLateMinutes: number; purpose?: "automated" | "marketing"; attachments?: string[]; replyTo?: string[] }
  | { id: string; type: "text"; body: string; maxLateMinutes: number; quietHours: "defer" | "skip" }
  | { id: string; type: "alert"; text: string }
  | { id: string; type: "wait"; minutes?: number; hours?: number; days?: number; at?: string }
  | { id: string; type: "before_appointment"; minutes: number }
  | { id: string; type: "if"; when: Condition; then: Step[]; else?: Step[] }
  | { id: string; type: "add_tag" | "remove_tag"; tag: string }
  | { id: string; type: "stage"; to: (typeof STAGES)[number]; onlyFrom?: (typeof STAGES)[number][] }
  | { id: string; type: "task"; title: string; dueInDays?: number }
  | { id: string; type: "end" };

export const StepSchema: z.ZodType<Step> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z
      .object({
        id,
        type: z.literal("email"),
        subject: text(200),
        body: text(20_000),
        maxLateMinutes: z.number().int().min(1).max(60 * 24 * 14),
        purpose: z.enum(["automated", "marketing"]).optional(),
        /** Keys of the automation's `files`, sent with the email as attachments. */
        attachments: z.array(fileKey).min(1).max(FILE_LIMITS.perEmail).optional(),
        /** Where their replies go (Reply-To), when not only to info@: Spiral NY's own addresses only. */
        replyTo: z
          .array(z.string().trim().toLowerCase().refine((a) => !replyAddressProblem(a), "Replies can only go to Spiral NY's own email addresses."))
          .min(1)
          .max(REPLY_TO_MAX)
          .refine((xs) => new Set(xs).size === xs.length, "The same address is there twice.")
          .optional(),
      })
      .strict(),
    z.object({ id, type: z.literal("text"), body: text(1600), maxLateMinutes: z.number().int().min(1).max(60 * 24 * 14), quietHours: z.enum(["defer", "skip"]) }).strict(),
    z.object({ id, type: z.literal("alert"), text: text(600) }).strict(),
    z
      .object({
        id,
        type: z.literal("wait"),
        minutes: z.number().int().min(1).max(60 * 24).optional(),
        hours: z.number().int().min(1).max(24 * 31).optional(),
        days: z.number().int().min(1).max(366).optional(),
        at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time like 09:00.").optional(),
      })
      .strict()
      .refine((w) => w.minutes || w.hours || w.days || w.at, "A wait needs a length or a time of day."),
    // Minutes before the appointment; a negative number is after it ("1 day after": -1440).
    z.object({ id, type: z.literal("before_appointment"), minutes: z.number().int().min(-60 * 24 * 7).max(60 * 24 * 7) }).strict(),
    z.object({ id, type: z.literal("if"), when: ConditionSchema, then: z.array(StepSchema), else: z.array(StepSchema).optional() }).strict(),
    z.object({ id, type: z.enum(["add_tag", "remove_tag"]), tag: z.string().trim().min(1).max(60) }).strict(),
    z.object({ id, type: z.literal("stage"), to: z.enum(STAGES), onlyFrom: z.array(z.enum(STAGES)).min(1).optional() }).strict(),
    z.object({ id, type: z.literal("task"), title: text(200), dueInDays: z.number().int().min(0).max(365).optional() }).strict(),
    z.object({ id, type: z.literal("end") }).strict(),
  ]) as unknown as z.ZodType<Step>,
);

// ---------------------------------------------------------------------------------------------
// The whole definition

/** Event data that must match (a value, or any of a list), e.g. { tag: "100% benefits" }. */
const MatchSchema = z.record(z.string(), z.union([z.string(), z.array(z.string()).min(1)]));

/** How many other ways an automation can start, besides its trigger. */
export const MAX_ALSO = 3;

/** A meeting's events: each meeting gets its own run, so a meeting automation starts only on its meeting. */
export const isMeetingEvent = (e: string) => e.startsWith("appointment.");

export const DefinitionSchema = z
  .object({
    trigger: z
      .object({
        event: z.enum(EVENT_TYPES),
        match: MatchSchema.optional(),
        /** And the lead must also be like this when it happens (whichever way it starts). */
        when: ConditionSchema.optional(),
      })
      .strict(),
    /**
     * Other ways it starts ("or when someone is tagged “park license”"), each an event and what it
     * carries; the trigger's `when` applies to them too. Optional, so definitions without it are as before.
     */
    also: z
      .array(z.object({ event: z.enum(EVENT_TYPES), match: MatchSchema.optional() }).strict())
      .max(MAX_ALSO)
      .optional(),
    exits: z.array(z.enum(Object.keys(EXITS) as [Exit, ...Exit[]])).default([]),
    /**
     * It has done its job when the lead has this tag ("Documents received"): tagging them ends the run at
     * once, and runs are labelled by it (`reached` when tagged, `notReached` when every step went by
     * without it). Optional, so definitions without it are as before.
     */
    goal: z
      .object({
        tag: z.string().trim().min(1, "Choose the tag that means it's done.").max(60),
        reached: z.string().trim().min(1).max(60).optional(),
        notReached: z.string().trim().min(1).max(60).optional(),
      })
      .strict()
      .optional(),
    /** Only ever once for a person (a welcome email), not again on a later event. */
    oncePerPerson: z.boolean().default(false),
    /** Event data that tells runs for the same person apart (one run per appointment). */
    subjectKey: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/).optional(),
    steps: z.array(StepSchema).min(1),
    /** Files its emails can carry, each by a key and a name ("Park Your License agreement and W-9"). */
    files: z
      .array(z.object({ key: fileKey, label: z.string().trim().min(1).max(120) }).strict())
      .max(FILE_LIMITS.perAutomation)
      .optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.also?.length && isMeetingEvent(d.trigger.event)) ctx.addIssue({ code: "custom", message: "A meeting automation starts only on its meeting." });
    if (d.also?.some((s) => isMeetingEvent(s.event))) ctx.addIssue({ code: "custom", message: "Another way it starts can't be a meeting (each meeting gets its own run)." });
    const fileKeys = new Set<string>();
    for (const f of d.files ?? []) {
      if (fileKeys.has(f.key)) ctx.addIssue({ code: "custom", message: `Two files are called “${f.key}”.` });
      fileKeys.add(f.key);
    }
    const seen = new Set<string>();
    const walk = (steps: Step[]) => {
      for (const s of steps) {
        if (seen.has(s.id)) ctx.addIssue({ code: "custom", message: `Two steps are called “${s.id}”.` });
        seen.add(s.id);
        if (s.type === "if") {
          walk(s.then);
          walk(s.else ?? []);
        }
        if (s.type === "email")
          for (const k of s.attachments ?? []) if (!fileKeys.has(k)) ctx.addIssue({ code: "custom", message: `The email “${s.id}” carries a file that isn't in the list.` });
        if (s.type === "email" && new Set(s.attachments ?? []).size !== (s.attachments ?? []).length)
          ctx.addIssue({ code: "custom", message: `The email “${s.id}” carries the same file twice.` });
        if (s.type === "before_appointment" && d.subjectKey !== "appointmentId")
          ctx.addIssue({ code: "custom", message: "A wait for an appointment needs runs kept per appointment (subjectKey: appointmentId)." });
      }
    };
    walk(d.steps);
  });
export type Definition = z.infer<typeof DefinitionSchema>;
export type Goal = NonNullable<Definition["goal"]>;
/** One way an automation starts: an event, and what it must carry. */
export type Start = { event: EventType; match?: Record<string, string | string[]> };

/** Every way it starts: the trigger first, then the others. */
export const startsOf = (d: Pick<Definition, "trigger" | "also">): Start[] => [{ event: d.trigger.event, match: d.trigger.match }, ...(d.also ?? [])];

/** How a run that reached the goal, and one that went through every step without it, are called. */
export function goalWords(goal: Goal): { reached: string; notReached: string } {
  return { reached: goal.reached ?? `Tagged “${goal.tag}”`, notReached: goal.notReached ?? "Went through every step" };
}

// ---------------------------------------------------------------------------------------------
// The compiled program

export type Instruction =
  | { op: "step"; step: Exclude<Step, { type: "if" | "end" }> }
  | { op: "branch"; stepId: string; when: Condition; elseAt: number }
  | { op: "jump"; to: number }
  | { op: "end"; stepId: string };

/** The keys of the files the emails carry, on any path, each once. */
export function attachedFiles(steps: Step[] | undefined, out = new Set<string>()): Set<string> {
  for (const s of steps ?? []) {
    if (s?.type === "email") for (const k of s.attachments ?? []) out.add(k);
    if (s?.type === "if") {
      attachedFiles(s.then, out);
      attachedFiles(s.else ?? [], out);
    }
  }
  return out;
}

/** Whether any step, on any path, sends an email (each one carries Spiral NY's postal address). */
export function sendsEmail(steps: Step[]): boolean {
  return steps.some((s) => s.type === "email" || (s.type === "if" && (sendsEmail(s.then) || sendsEmail(s.else ?? []))));
}

/** The steps as a flat list: an "if" becomes a branch that jumps past its "then" when false. */
export function compile(steps: Step[]): Instruction[] {
  const out: Instruction[] = [];
  const emit = (list: Step[]) => {
    for (const s of list) {
      if (s.type === "if") {
        const branchAt = out.length;
        out.push({ op: "branch", stepId: s.id, when: s.when, elseAt: -1 });
        emit(s.then);
        if (s.else?.length) {
          const jumpAt = out.length;
          out.push({ op: "jump", to: -1 });
          (out[branchAt] as Extract<Instruction, { op: "branch" }>).elseAt = out.length;
          emit(s.else);
          (out[jumpAt] as Extract<Instruction, { op: "jump" }>).to = out.length;
        } else {
          (out[branchAt] as Extract<Instruction, { op: "branch" }>).elseAt = out.length;
        }
      } else if (s.type === "end") {
        out.push({ op: "end", stepId: s.id });
      } else {
        out.push({ op: "step", step: s });
      }
    }
  };
  emit(steps);
  return out;
}

/** Merge fields only an automation can use (filled from what started the run). */
export const AUTOMATION_FIELDS = [
  { key: "appointment_date", label: "The appointment's day (Thursday, December 3)" },
  { key: "appointment_time", label: "The appointment's time (12:30 PM)" },
  { key: "appointment_place", label: "Where it is (an address or a meeting link)" },
  { key: "form_name", label: "The form they filled" },
  { key: "form_page", label: "The page on spiralny.com they filled the form on" },
  { key: "onboarding_link", label: "Their link to the Welcome (onboarding) form for their plan" },
] as const;
