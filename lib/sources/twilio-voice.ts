/**
 * Twilio Programmable Voice over plain fetch, HTTP Basic with an API Key SID and secret:
 *  - Create a Call: POST /2010-04-01/Accounts/{AccountSid}/Calls.json with To, From, Url (the TwiML
 *    to run when it's answered), Method, StatusCallback + StatusCallbackEvent (one parameter per
 *    event), StatusCallbackMethod, Timeout (twilio.com/docs/voice/api/call-resource).
 *  - A recording's audio: GET /2010-04-01/Accounts/{AccountSid}/Recordings/{RecordingSid}.mp3, and
 *    DELETE …/Recordings/{RecordingSid}.json once Spiral OS has its own copy
 *    (twilio.com/docs/voice/api/recording).
 * Creating a call is never retried here: a lost reply could otherwise ring someone twice.
 */
import { HttpError, type Fetch } from "./http";

const API = "https://api.twilio.com/2010-04-01";

export type VoiceAuth = { accountSid: string; apiKeySid: string; apiKeySecret: string; number: string };

const auth = (c: VoiceAuth) => `Basic ${Buffer.from(`${c.apiKeySid}:${c.apiKeySecret}`).toString("base64")}`;
const account = (c: VoiceAuth) => `${API}/Accounts/${encodeURIComponent(c.accountSid)}`;

/** Rings `to` from Spiral NY's number; when they answer, Twilio fetches `url` for what to do. */
export async function placeCall(fetchFn: Fetch, c: VoiceAuth, o: { to: string; url: string; statusCallback: string; timeout?: number }): Promise<{ sid: string; status: string }> {
  const body = new URLSearchParams({ To: o.to, From: c.number, Url: o.url, Method: "POST", StatusCallback: o.statusCallback, StatusCallbackMethod: "POST", Timeout: String(o.timeout ?? 25) });
  for (const e of ["initiated", "ringing", "answered", "completed"]) body.append("StatusCallbackEvent", e);
  const res = await fetchFn(`${account(c)}/Calls.json`, {
    method: "POST",
    headers: { authorization: auth(c), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError("Twilio", res.status, text);
  return JSON.parse(text) as { sid: string; status: string };
}

/** The recording's MP3, or null when Twilio no longer has it. */
export async function recordingAudio(fetchFn: Fetch, c: VoiceAuth, recordingSid: string): Promise<Uint8Array | null> {
  const res = await fetchFn(`${account(c)}/Recordings/${encodeURIComponent(recordingSid)}.mp3`, { headers: { authorization: auth(c) }, signal: AbortSignal.timeout(60_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError("Twilio", res.status, await res.text().catch(() => ""));
  return new Uint8Array(await res.arrayBuffer());
}

/** Deletes Twilio's copy (Spiral OS keeps its own). Already gone counts as deleted. */
export async function deleteRecording(fetchFn: Fetch, c: VoiceAuth, recordingSid: string): Promise<void> {
  const res = await fetchFn(`${account(c)}/Recordings/${encodeURIComponent(recordingSid)}.json`, { method: "DELETE", headers: { authorization: auth(c) }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok && res.status !== 404) throw new HttpError("Twilio", res.status, await res.text().catch(() => ""));
}
