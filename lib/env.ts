import "server-only";
import { z } from "zod";

/**
 * Server environment, validated once and read lazily so `next build` works
 * without secrets. Every integration is optional: when its variables are
 * missing, the matching Analytics section stays on sample data.
 */
const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

/** A channel's ceiling: outbox, allowlist or live, or Settings' words for them (off, test, on); anything else is outbox. */
const SEND_WORDS: Record<string, string> = { off: "outbox", test: "allowlist", on: "live" };
const sendMode = z.preprocess(
  (v) => (typeof v === "string" ? (SEND_WORDS[v.trim().toLowerCase()] ?? v.trim().toLowerCase()) : v),
  z.enum(["outbox", "allowlist", "live"]).catch("outbox"),
);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: optionalString,
  TIMEZONE: z.string().default("America/New_York"),

  // Database: Supabase Postgres connection string. Unset locally -> embedded Postgres.
  DATABASE_URL: optionalString,

  // Supabase Auth (sign-in).
  NEXT_PUBLIC_SUPABASE_URL: optionalString,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: optionalString,

  // Encrypts stored OAuth tokens (64 hex chars = 32 bytes).
  APP_ENCRYPTION_KEY: optionalString,
  // Shared secret the Railway cron service sends to /api/cron/sync.
  CRON_SECRET: optionalString,

  // Google (OAuth app in the outreachify.io Workspace, signed in as GOOGLE_ACCOUNT_EMAIL).
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  // The only Google account allowed to connect. Whatever it can read, Spiral OS can read.
  GOOGLE_ACCOUNT_EMAIL: optionalString,
  GA4_PROPERTY_ID: optionalString,
  // Search Console property. Unset = picked automatically from what the account can read.
  GSC_SITE_URL: optionalString,
  // Spiral NY's lead sheet (the ID in its docs.google.com/spreadsheets/d/<ID>/ link).
  LEAD_SHEET_ID: optionalString,
  // Gmail search that finds the WPForms "Spiral OS" notifications.
  GMAIL_FORMS_QUERY: z.string().default('subject:"Spiral OS entry"'),
  // Who may send those notifications (domains or exact addresses, comma-separated). An entry only
  // adds or moves a lead, or starts an automation, when Gmail confirms it came from one of these.
  FORM_EMAIL_SENDERS: z.string().default("spiralny.com"),

  // Instantly API v2 key (scope all:read).
  INSTANTLY_API_KEY: optionalString,

  // Sending (Leads). The most each channel may do here; Settings can only lower it, and anything
  // but production is held to "allowlist" at most. outbox = nothing leaves Spiral OS; allowlist =
  // only to SENDING_ALLOWLIST, the team's own addresses and Settings' test list; live = anyone.
  // Settings' own words work too (off, test, on); a value it can't read is "outbox", so a typo on the
  // host holds messages (and Settings says sending isn't allowed) instead of stopping the whole app.
  SENDING_MODE_EMAIL: sendMode,
  SENDING_MODE_SMS: sendMode,
  SENDING_ALLOWLIST: optionalString,

  // Email goes out through Spiral NY's Google Workspace as this mailbox (domain-wide delegation
  // to a service account; scopes gmail.send + gmail.readonly, nothing else).
  MAIL_SENDER: z.string().trim().toLowerCase().default("info@spiralny.com"),
  // The service account's JSON key, as downloaded (or base64 of it).
  MAIL_SERVICE_ACCOUNT_KEY: optionalString,

  // Twilio: the account, an API key to send with, and the Auth Token that signs Twilio's webhooks.
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_API_KEY_SID: optionalString,
  TWILIO_API_KEY_SECRET: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  TWILIO_MESSAGING_SERVICE_SID: optionalString,
  // Calls (R5): Spiral NY's number calls go out from (E.164), and whose "A call comes in" webhook
  // points at /api/webhooks/twilio/voice.
  TWILIO_VOICE_NUMBER: optionalString,

  // HighLevel, read-only, until Spiral NY cancels it: a Private Integration token of the SPiRALNY
  // sub-account and that sub-account's id. Spiral OS only ever reads with it (lib/sources/highlevel.ts).
  GHL_PRIVATE_TOKEN: optionalString,
  GHL_LOCATION_ID: optionalString,

  // File bytes in production: a private Supabase Storage bucket, reached with a secret key
  // (sb_secret_…, server only; lib/storage). Without it production keeps no files.
  SUPABASE_SECRET_KEY: optionalString,
  STORAGE_BUCKET: z.string().trim().default("spiral-files"),

  // Onboarding (R4). New agents' Google accounts: a service account holding its own admin role
  // (Users: Create; Groups), never a super admin. Their group(s), comma-separated group emails or
  // ids, and the organizational unit (top level when unset).
  GOOGLE_WORKSPACE_DOMAIN: z.string().trim().toLowerCase().default("spiralny.com"),
  PROVISIONING_SERVICE_ACCOUNT_KEY: optionalString,
  ONBOARDING_GROUPS: optionalString,
  ONBOARDING_ORG_UNIT: optionalString,
  // SPiRALNY Cloud logins on spiralny.com: an admin's username and Application Password.
  WORDPRESS_URL: z.string().trim().default("https://spiralny.com"),
  WORDPRESS_USER: optionalString,
  WORDPRESS_APP_PASSWORD: optionalString,
  WORDPRESS_ROLE: z.string().trim().default("agent"),
  CLOUD_URL: z.string().trim().default("https://spiralny.com/spiralny-cloud/"),
  // Who gets the "New website profile" email (comma-separated); nobody when unset.
  ONBOARDING_NOTIFY: optionalString,
  // Spiral NY's Zaps after the cutover (Webhooks by Zapier → /api/webhooks/zapier/contact), sent as
  // the x-spiral-secret header. At least 24 characters (openssl rand -hex 24).
  ZAPIER_SECRET: optionalString,
  // Marcel's calendar, read as him (domain-wide delegation, calendar.events.readonly) for appointments.
  CALENDAR_SERVICE_ACCOUNT_KEY: optionalString,
  CALENDAR_OWNER: optionalString,
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Reads a set of variables as the server would (exported for tests). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  return parsed.data;
}

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

export const isProduction = () => env().NODE_ENV === "production";

export const supabaseAuthConfigured = () =>
  Boolean(env().NEXT_PUBLIC_SUPABASE_URL && env().NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);

export const googleConfigured = () => Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);
