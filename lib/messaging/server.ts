import "server-only";
/**
 * Sending, wired to this server: the providers from the environment (Gmail as info@ through the
 * service account, Twilio), and the background tick the scheduler calls every 20 seconds
 * (/api/cron/messages): send what's due, settle unconfirmed messages, read new email.
 */
import { getDb } from "@/lib/db";
import type { Db } from "@/lib/db/types";
import { env } from "@/lib/env";
import { parseKey } from "@/lib/crypto";
import { parseServiceAccountKey, serviceAccountTokens, type TokenSource } from "@/lib/sources/google-service-account";
import { gmailMailbox, MAIL_SCOPES, type Mailbox } from "@/lib/sources/gmail-workspace";
import type { TwilioConfig } from "@/lib/sources/twilio";
import { readMarker } from "@/lib/sync/lease";
import { importMail, type ImportResult } from "./inbound";
import { dispatch, reconcile, type DispatchDeps, type DispatchSummary } from "./outbox";
import { gmailProvider, SendFailure, twilioProvider, type Providers } from "./providers";
import { storageFromEnv } from "@/lib/storage";
import { ceilingFrom } from "./settings";

export function twilioConfig(): TwilioConfig | null {
  const e = env();
  if (!e.TWILIO_ACCOUNT_SID || !e.TWILIO_API_KEY_SID || !e.TWILIO_API_KEY_SECRET || !e.TWILIO_AUTH_TOKEN || !e.TWILIO_MESSAGING_SERVICE_SID) return null;
  return {
    accountSid: e.TWILIO_ACCOUNT_SID,
    apiKeySid: e.TWILIO_API_KEY_SID,
    apiKeySecret: e.TWILIO_API_KEY_SECRET,
    authToken: e.TWILIO_AUTH_TOKEN,
    messagingServiceSid: e.TWILIO_MESSAGING_SERVICE_SID,
  };
}

export const appUrl = (): string | null => env().APP_URL?.replace(/\/+$/, "") ?? null;

// One token source per process, so Google's access token is reused between requests.
const holder = globalThis as unknown as { __spiralMailTokens?: { key: string; tokens: TokenSource }; __spiralMessagesTick?: Promise<TickResult> };

export function mailbox(): Mailbox | null {
  const e = env();
  const key = parseServiceAccountKey(e.MAIL_SERVICE_ACCOUNT_KEY);
  if (!key) return null;
  const id = `${key.client_email}|${e.MAIL_SENDER}`;
  if (holder.__spiralMailTokens?.key !== id) {
    holder.__spiralMailTokens = { key: id, tokens: serviceAccountTokens({ fetch, key, scopes: MAIL_SCOPES, subject: e.MAIL_SENDER }) };
  }
  return gmailMailbox(fetch, holder.__spiralMailTokens.tokens);
}

export function providers(): Providers {
  const box = mailbox();
  const twilio = twilioConfig();
  const url = appUrl();
  return {
    email: box ? gmailProvider(box, env().MAIL_SENDER) : null,
    sms: twilio ? twilioProvider(fetch, twilio, url ? `${url}/api/webhooks/twilio/status` : null) : null,
  };
}

function encryptionKey(): Buffer | null {
  try {
    return parseKey(env().APP_ENCRYPTION_KEY);
  } catch {
    return null;
  }
}

/**
 * The team's own files an email carries (an automation's PDFs, a new agent's photo), from this
 * server's storage. Without storage (production before Supabase Storage is set up) the email waits.
 */
async function readStoredFile(path: string): Promise<Buffer | null> {
  const storage = storageFromEnv();
  if (!storage) throw new SendFailure("Files can't be read on this server yet (storage isn't set up).", "retry", "no_storage");
  const bytes = await storage.get(path);
  return bytes ? Buffer.from(bytes) : null;
}

export function dispatchDeps(db: Db): DispatchDeps {
  const e = env();
  return {
    db,
    providers: providers(),
    ceiling: ceilingFrom(e),
    envAllowlist: e.SENDING_ALLOWLIST,
    timeZone: e.TIMEZONE,
    appUrl: appUrl(),
    encryptionKey: encryptionKey(),
    readFile: readStoredFile,
  };
}

/** Sends one message now (a person pressed Send and waits for it). */
export async function sendNow(messageId: string): Promise<DispatchSummary> {
  const db = await getDb();
  return dispatch(dispatchDeps(db), { onlyId: messageId });
}

export type TickResult = { sent: DispatchSummary; reconciled: { confirmed: number; unknown: number }; mail: ImportResult | null };

/** Email is read at most once a minute, whatever the tick's pace. */
const MAIL_EVERY_MS = 55_000;

async function tick(): Promise<TickResult> {
  const db = await getDb();
  const deps = dispatchDeps(db);
  const sent = await dispatch(deps, { budgetMs: 15_000 });
  // A problem confirming earlier sends must never stop replies from being read.
  const reconciled = await reconcile(deps).catch((error) => {
    console.error("Reconcile failed:", error);
    return { confirmed: 0, unknown: 0 };
  });
  let mail: ImportResult | null = null;
  const box = mailbox();
  if (box) {
    const last = await readMarker(db, "gmail_import_at");
    if (!last || Date.now() - new Date(last).getTime() >= MAIL_EVERY_MS) {
      mail = await importMail({ db, mailbox: box, mailAddress: env().MAIL_SENDER, budgetMs: 25_000 });
    }
  }
  return { sent, reconciled, mail };
}

/** The background tick; a tick still running when the next is asked for is simply waited on. */
export function messagesTick(): Promise<TickResult> {
  holder.__spiralMessagesTick ??= tick().finally(() => {
    holder.__spiralMessagesTick = undefined;
  });
  return holder.__spiralMessagesTick;
}

export type ChannelStatus = { connected: boolean; detail: string };

/** What Settings shows about each connection (never a secret). */
export function connections(): { email: ChannelStatus; sms: ChannelStatus } {
  const e = env();
  const key = parseServiceAccountKey(e.MAIL_SERVICE_ACCOUNT_KEY);
  const twilio = twilioConfig();
  return {
    email: key
      ? { connected: true, detail: `Sends as ${e.MAIL_SENDER} through Google Workspace.` }
      : { connected: false, detail: `Not connected yet: OpsLabs connects Spiral NY's Google Workspace (it sends as ${e.MAIL_SENDER}).` },
    sms: twilio
      ? { connected: true, detail: "Texts go out through Spiral NY's Twilio account." }
      : { connected: false, detail: "Not connected yet: OpsLabs connects Spiral NY's Twilio account." },
  };
}
