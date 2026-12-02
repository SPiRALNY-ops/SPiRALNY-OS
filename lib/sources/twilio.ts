/**
 * Twilio Programmable Messaging over plain fetch. From the official docs:
 *  - Create a Message: POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Messages.json,
 *    HTTP Basic with an API Key SID and secret, form fields To (E.164), MessagingServiceSid (Twilio
 *    picks the sender from the service's pool), Body (up to 1,600 characters), StatusCallback.
 *    The answer has sid, status, error_code
 *    (https://www.twilio.com/docs/messaging/api/message-resource).
 *  - Read Messages: GET .../Messages.json with To and DateSent> (on or after a YYYY-MM-DD day).
 *  - Webhook signatures: X-Twilio-Signature = base64(HMAC-SHA1(Auth Token, the full URL Twilio
 *    called + every POST parameter, sorted by name, as name followed by value))
 *    (https://www.twilio.com/docs/usage/webhooks/webhooks-security). The URL must be the one
 *    Twilio used, byte for byte, which behind Railway's proxy means rebuilding it from APP_URL.
 * Sending is never retried here (retries: 0); see lib/messaging/providers.ts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { requestJson, type Fetch } from "./http";

const API = "https://api.twilio.com/2010-04-01";

export type TwilioConfig = {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  authToken: string;
  messagingServiceSid: string;
};

export type TwilioMessage = {
  sid: string;
  status: string;
  to: string;
  from: string | null;
  body: string;
  date_created: string;
  error_code: number | null;
  error_message?: string | null;
};

const auth = (c: TwilioConfig) => `Basic ${Buffer.from(`${c.apiKeySid}:${c.apiKeySecret}`).toString("base64")}`;

export function sendSms(fetchFn: Fetch, c: TwilioConfig, m: { to: string; body: string; statusCallback?: string }): Promise<TwilioMessage> {
  const form: Record<string, string> = { To: m.to, MessagingServiceSid: c.messagingServiceSid, Body: m.body };
  if (m.statusCallback) form.StatusCallback = m.statusCallback;
  return requestJson<TwilioMessage>(fetchFn, `${API}/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json`, {
    service: "Twilio",
    method: "POST",
    form,
    headers: { authorization: auth(c) },
    retries: 0,
    timeoutMs: 20_000,
  });
}

/** Messages sent to `to` on or after `day` (YYYY-MM-DD), newest first. */
export async function messagesTo(fetchFn: Fetch, c: TwilioConfig, to: string, day: string): Promise<TwilioMessage[]> {
  const params = new URLSearchParams({ To: to, "DateSent>": day, PageSize: "50" });
  const res = await requestJson<{ messages?: TwilioMessage[] }>(
    fetchFn,
    `${API}/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json?${params}`,
    { service: "Twilio", headers: { authorization: auth(c) } },
  );
  return res.messages ?? [];
}

export function twilioSignature(authToken: string, url: string, params: Iterable<[string, string]>): string {
  const sorted = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const data = url + sorted.map(([k, v]) => k + v).join("");
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

/** Whether a webhook really came from Twilio (constant-time comparison). */
export function validTwilioSignature(authToken: string, url: string, params: Iterable<[string, string]>, signature: string | null): boolean {
  if (!signature) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Twilio's error codes that mean the number will never take a text (opted out, invalid, a landline). */
export const PERMANENT_SMS_ERRORS: Record<string, string> = {
  "21610": "They replied STOP, so Twilio won't text them.",
  "21211": "That isn't a valid phone number.",
  "21614": "That number can't get texts (likely a landline).",
  "30005": "That number doesn't exist any more.",
  "30006": "That number can't get texts (a landline, or the carrier can't be reached).",
};

/** Short, plain words for Twilio's delivery errors. */
export const SMS_ERROR_LABELS: Record<string, string> = {
  ...PERMANENT_SMS_ERRORS,
  "30003": "Their phone was off or out of signal.",
  "30007": "The carrier filtered it as possible spam.",
};
