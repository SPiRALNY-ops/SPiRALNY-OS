/**
 * Sending settings, kept in spiral.settings and changed by the owner in Settings. The
 * environment sets a ceiling per channel that the page can't raise (see lib/env.ts): a test server
 * can never text a real lead, whatever the page says.
 */
import { z } from "zod";
import type { Db } from "@/lib/db/types";
import { toE164 } from "@/lib/phone";
import { lowerMode, type Channel, type SendMode } from "./types";

type Tx = Pick<Db, "query">;

const Mode = z.enum(["outbox", "allowlist", "live"]);

/** Marcel approves both before calls go through Spiral OS. */
export const DEFAULT_RECORDING_NOTICE = "Thanks for calling SPiRALNY. This call may be recorded.";
export const DEFAULT_OUTBOUND_NOTICE = "This is a call from SPiRALNY. It may be recorded.";
export const DEFAULT_VOICEMAIL_GREETING = "Sorry we missed you. Please leave your name, number and a short message after the tone, and we'll call you back.";
const Hour = z.number().int().min(0).max(23);

export const MessagingSettings = z.object({
  modes: z.object({ email: Mode, sms: Mode }).default({ email: "outbox", sms: "outbox" }),
  /** Everything waits (nothing is dropped) until someone resumes. */
  paused: z.boolean().default(false),
  /** Texts go out between these hours, their time. */
  quietHours: z
    .object({ start: Hour, end: Hour })
    .refine((q) => q.start < q.end, "Quiet hours must end after they start.")
    .default({ start: 9, end: 20 }),
  /** Under Google's 2,000 a day per mailbox, so a busy day never locks info@ out. */
  emailDailyCap: z.number().int().min(1).max(2000).default(1500),
  /** The postal address every marketing email must show (CAN-SPAM). */
  companyAddress: z.string().trim().max(200).default(""),
  /** Extra addresses that get messages in "allowlist" mode (emails or phone numbers). */
  testAddresses: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  /** Calls to and from Spiral NY's Twilio number (R5). */
  calls: z
    .object({
      /** Who a call to Spiral NY's number rings when the caller has no assignee with a cell (null: everyone with a cell). */
      ringUserId: z.uuid().nullable().default(null),
      ringSeconds: z.number().int().min(10).max(60).default(25),
      /** Played to someone calling Spiral NY before they're connected (and recorded). */
      recordingNotice: z.string().trim().min(10).max(300).default(DEFAULT_RECORDING_NOTICE),
      /** Played to a lead the team calls, when they pick up, before they're connected (and recorded). */
      outboundNotice: z.string().trim().min(10).max(300).default(DEFAULT_OUTBOUND_NOTICE),
      voicemailGreeting: z.string().trim().min(10).max(400).default(DEFAULT_VOICEMAIL_GREETING),
    })
    .default({
      ringUserId: null,
      ringSeconds: 25,
      recordingNotice: DEFAULT_RECORDING_NOTICE,
      outboundNotice: DEFAULT_OUTBOUND_NOTICE,
      voicemailGreeting: DEFAULT_VOICEMAIL_GREETING,
    }),
});
export type MessagingSettings = z.infer<typeof MessagingSettings>;
export const DEFAULT_SETTINGS: MessagingSettings = MessagingSettings.parse({});

/** US law (CAN-SPAM) puts Spiral NY's postal address on every automated email, so nothing that sends one goes On without it. */
export const NO_POSTAL_ADDRESS = "Add Spiral NY's postal address first (Settings, Sending): US law requires it on every automated email.";
export const KEEP_POSTAL_ADDRESS = "Keep the postal address while email or an automation that emails is On: US law requires it on every automated email.";
export const hasPostalAddress = (s: Pick<MessagingSettings, "companyAddress">) => s.companyAddress.trim().length > 0;

/**
 * Whether these sending settings may be saved: email On needs the postal address. `emailingAutomationsOn`
 * counts automations that are On and send email (they need it too, whatever email's own switch says).
 */
export function postalAddressProblem(next: MessagingSettings, current: MessagingSettings, emailingAutomationsOn: number): string | null {
  if (hasPostalAddress(next)) return null;
  // Switching email On without one.
  if (next.modes.email === "live" && current.modes.email !== "live") return NO_POSTAL_ADDRESS;
  // Emptying it while email, or an automation that emails, is On.
  if (hasPostalAddress(current) && (next.modes.email === "live" || emailingAutomationsOn > 0)) return KEEP_POSTAL_ADDRESS;
  return null;
}

const KEY = "messaging";

/** The stored settings; anything missing or unreadable falls back to the safe default. */
export async function readSettings(db: Tx): Promise<MessagingSettings> {
  const [row] = await db.query<{ value: unknown }>("select value from spiral.settings where key = $1", [KEY]);
  const parsed = MessagingSettings.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function writeSettings(db: Tx, actorId: string | null, next: MessagingSettings): Promise<void> {
  const value = MessagingSettings.parse(next);
  await db.query(
    `insert into spiral.settings (key, value, updated_at, updated_by) values ($1, $2::jsonb, now(), $3)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [KEY, JSON.stringify(value), actorId],
  );
}

export type Ceiling = Record<Channel, SendMode>;

/** The environment's ceiling: what it says, but never "live" outside production. */
export function ceilingFrom(env: { NODE_ENV: string; SENDING_MODE_EMAIL: SendMode; SENDING_MODE_SMS: SendMode }): Ceiling {
  const cap = (m: SendMode): SendMode => (env.NODE_ENV === "production" ? m : lowerMode(m, "allowlist"));
  return { email: cap(env.SENDING_MODE_EMAIL), sms: cap(env.SENDING_MODE_SMS) };
}

/** What each channel actually does: the lower of the ceiling and the setting. */
export function effectiveModes(ceiling: Ceiling, settings: MessagingSettings): Ceiling {
  return { email: lowerMode(ceiling.email, settings.modes.email), sms: lowerMode(ceiling.sms, settings.modes.sms) };
}

/** An email (lower-case) or a phone (E.164) as it's compared everywhere; null when it's neither. */
export function normalizeAddress(value: string): string | null {
  const v = value.trim();
  if (v.includes("@")) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v.toLowerCase() : null;
  return toE164(v);
}

/**
 * Who gets messages in "allowlist" mode: the environment's list, Settings' test addresses, and the
 * team's own logins and cells (so alerts and "send a test to me" work while trying things out).
 */
export async function allowlist(db: Tx, envList: string | undefined, settings: MessagingSettings): Promise<Set<string>> {
  const team = await db.query<{ email: string; cell_phone: string | null }>("select email, cell_phone from spiral.profiles");
  const all = [
    ...(envList ?? "").split(/[,\s]+/),
    ...settings.testAddresses,
    ...team.flatMap((t) => [t.email, t.cell_phone ?? ""]),
  ];
  return new Set(all.map((a) => (a ? normalizeAddress(a) : null)).filter((a): a is string => Boolean(a)));
}
