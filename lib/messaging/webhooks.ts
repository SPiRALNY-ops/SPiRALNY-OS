/**
 * Checking and reading Twilio's webhooks. Behind Railway's proxy the request this server sees is
 * http://<internal host>, not the address Twilio called, so the URL that was signed is rebuilt
 * from APP_URL plus the path and query exactly as they arrived. A webhook that isn't signed with
 * this account's Auth Token, or names another account, is refused.
 */
import { readForm } from "@/lib/request-body";
import { validTwilioSignature, type TwilioConfig } from "@/lib/sources/twilio";

/** The most a Twilio webhook may send (a text is at most 1,600 characters, plus ten media links). */
export const TWILIO_MAX_BODY = 64 * 1024;

/** Twilio reads an empty <Response/> as "nothing to send back" (TwiML, text/xml). */
export const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
export const twimlResponse = () => new Response(EMPTY_TWIML, { status: 200, headers: { "content-type": "text/xml; charset=utf-8" } });

export type TwilioWebhook = { ok: true; params: Map<string, string>; search: URLSearchParams } | { ok: false; response: Response };

export async function readTwilioWebhook(request: Request, config: Pick<TwilioConfig, "accountSid" | "authToken"> | null, appUrl: string | null): Promise<TwilioWebhook> {
  if (!config || !appUrl) return { ok: false, response: Response.json({ error: "Twilio isn't set up on this server." }, { status: 503 }) };
  const raw = new URL(request.url);
  // Read before the signature can be checked, so capped: Twilio's own webhooks are a few KB.
  const form = await readForm(request, TWILIO_MAX_BODY);
  if (form === "too-large") return { ok: false, response: Response.json({ error: "Too large." }, { status: 413 }) };
  if (form === "unreadable") return { ok: false, response: Response.json({ error: "Expected a form." }, { status: 400 }) };
  const entries: [string, string][] = [];
  for (const [k, v] of form.entries()) if (typeof v === "string") entries.push([k, v]);
  const signedUrl = `${appUrl.replace(/\/+$/, "")}${raw.pathname}${raw.search}`;
  if (!validTwilioSignature(config.authToken, signedUrl, entries, request.headers.get("x-twilio-signature"))) {
    return { ok: false, response: Response.json({ error: "Signature check failed." }, { status: 403 }) };
  }
  const params = new Map(entries);
  if (params.get("AccountSid") !== config.accountSid) return { ok: false, response: Response.json({ error: "Wrong account." }, { status: 403 }) };
  return { ok: true, params, search: raw.searchParams };
}

/** MediaUrl0..N and MediaContentType0..N from an incoming text. */
export function mediaFrom(params: Map<string, string>): { url: string; contentType: string }[] {
  const n = Math.min(Number(params.get("NumMedia") ?? 0) || 0, 10);
  const out: { url: string; contentType: string }[] = [];
  for (let i = 0; i < n; i++) {
    const url = params.get(`MediaUrl${i}`);
    if (url?.startsWith("https://")) out.push({ url, contentType: params.get(`MediaContentType${i}`) ?? "application/octet-stream" });
  }
  return out;
}
