/**
 * The TwiML Spiral OS answers Twilio's voice webhooks with, built from plain strings with every value
 * escaped. Names and values from Twilio's TwiML reference (twilio.com/docs/voice/twiml/dial,
 * /number, /record, /gather, /say):
 *  - <Dial timeout> counts 5 seconds more than given ("Twilio adds a 5 second buffer"), so a ring of
 *    N seconds is timeout N − 5. record="record-from-answer-dual": both sides, from the answer.
 *  - <Number url> runs on the answered phone before it's connected; only <Play>, <Say>, <Gather>
 *    and <Hangup> may be in it. Spiral OS uses it to screen (press 1), because a phone's own
 *    voicemail picking up otherwise counts as an answer.
 *  - <Record> always has an action (without one Twilio requests the same URL again: a loop).
 *  - <Say> always names its voice (the account default can be a Basic voice, "not for production").
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const attrs = (a: Record<string, string | number | boolean | undefined>) =>
  Object.entries(a)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ` ${k}="${esc(String(v))}"`)
    .join("");

export const twiml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
export const say = (text: string) => `<Say${attrs({ voice: "Polly.Joanna", language: "en-US" })}>${esc(text)}</Say>`;
export const hangup = () => "<Hangup/>";

/** Rings these numbers at once (the first to answer gets the call), recording both sides from the answer. */
export function dial(o: {
  numbers: { to: string; url?: string }[];
  /** How long the phones ring, in seconds (Twilio's own 5 seconds included). */
  ringFor: number;
  callerId?: string;
  action: string;
  recordingStatusCallback: string;
}): string {
  const numbers = o.numbers.map((n) => `<Number${attrs({ url: n.url, method: n.url ? "POST" : undefined })}>${esc(n.to)}</Number>`).join("");
  return `<Dial${attrs({
    timeout: Math.max(5, o.ringFor - 5),
    callerId: o.callerId,
    record: "record-from-answer-dual",
    recordingStatusCallback: o.recordingStatusCallback,
    recordingStatusCallbackEvent: "completed",
    recordingStatusCallbackMethod: "POST",
    action: o.action,
    method: "POST",
  })}>${numbers}</Dial>`;
}

/** A voicemail after the beep, up to two minutes; the action URL hears how it went. */
export function record(o: { action: string; recordingStatusCallback: string; maxLength?: number }): string {
  return `<Record${attrs({
    maxLength: o.maxLength ?? 120,
    timeout: 5,
    playBeep: true,
    trim: "trim-silence",
    action: o.action,
    method: "POST",
    recordingStatusCallback: o.recordingStatusCallback,
    recordingStatusCallbackEvent: "completed",
    recordingStatusCallbackMethod: "POST",
  })}/>`;
}

/** One key from the phone (the screen: "press 1"); nothing pressed falls through to what follows. */
export function gather(o: { action: string; prompt: string; seconds?: number }): string {
  return `<Gather${attrs({ input: "dtmf", numDigits: 1, timeout: o.seconds ?? 8, action: o.action, method: "POST", actionOnEmptyResult: false })}>${say(o.prompt)}</Gather>`;
}

export const twimlResponseOf = (xml: string) => new Response(xml, { status: 200, headers: { "content-type": "text/xml; charset=utf-8" } });
