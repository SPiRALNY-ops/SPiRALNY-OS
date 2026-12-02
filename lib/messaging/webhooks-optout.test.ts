/**
 * Twilio's webhooks as this server receives them (behind a proxy, signed with the Auth Token),
 * and unsubscribing from an email's link.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { twilioSignature } from "@/lib/sources/twilio";
import { describeUnsubscribe, maskEmail, unsubscribe } from "./optout";
import { queueMessage } from "./outbox";
import { unsubscribeToken } from "./unsubscribe";
import { EMPTY_TWIML, mediaFrom, readTwilioWebhook, twimlResponse } from "./webhooks";

const config = { accountSid: "AC1", apiKeySid: "SK1", apiKeySecret: "s", authToken: "tok", messagingServiceSid: "MG1" };
const APP = "https://os.spiralny.com";

function signed(path: string, fields: Record<string, string>, opts: { token?: string; signAs?: string } = {}) {
  const body = new URLSearchParams(fields);
  const signature = twilioSignature(opts.token ?? "tok", opts.signAs ?? `${APP}${path}`, Object.entries(fields));
  // The proxy hands the app an internal address; the signature was made for the public one.
  return new Request(`http://10.0.0.5:8080${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature },
    body,
  });
}

describe("Twilio webhooks", () => {
  const fields = { AccountSid: "AC1", MessageSid: "SM1", From: "+19175550134", To: "+16465510590", Body: "Hi & bye", NumMedia: "0" };

  it("accepts a correctly signed webhook, rebuilding the signed address from APP_URL", async () => {
    const hook = await readTwilioWebhook(signed("/api/webhooks/twilio/status?m=abc", fields), config, `${APP}/`);
    expect(hook.ok).toBe(true);
    if (hook.ok) {
      expect(hook.params.get("Body")).toBe("Hi & bye");
      expect(hook.search.get("m")).toBe("abc");
    }
  });

  it("refuses a bad signature, another account, a non-form body, or a server that isn't set up", async () => {
    const wrongToken = await readTwilioWebhook(signed("/api/webhooks/twilio/sms", fields, { token: "other" }), config, APP);
    expect(!wrongToken.ok && wrongToken.response.status).toBe(403);
    const wrongUrl = await readTwilioWebhook(signed("/api/webhooks/twilio/sms", fields, { signAs: "https://evil.example/api/webhooks/twilio/sms" }), config, APP);
    expect(!wrongUrl.ok && wrongUrl.response.status).toBe(403);
    const otherAccount = await readTwilioWebhook(signed("/api/webhooks/twilio/sms", { ...fields, AccountSid: "AC9" }), config, APP);
    expect(!otherAccount.ok && otherAccount.response.status).toBe(403);
    const unsigned = await readTwilioWebhook(new Request(`${APP}/api/webhooks/twilio/sms`, { method: "POST", body: new URLSearchParams(fields) }), config, APP);
    expect(!unsigned.ok && unsigned.response.status).toBe(403);
    const json = await readTwilioWebhook(new Request(`${APP}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), config, APP);
    expect(!json.ok && json.response.status).toBe(400);
    const notSetUp = await readTwilioWebhook(signed("/x", fields), null, APP);
    expect(!notSetUp.ok && notSetUp.response.status).toBe(503);
    const noAppUrl = await readTwilioWebhook(signed("/x", fields), config, null);
    expect(!noAppUrl.ok && noAppUrl.response.status).toBe(503);
  });

  it("reads pictures from a text, https only, at most ten", () => {
    const p = new Map(
      Object.entries({ NumMedia: "3", MediaUrl0: "https://api.twilio.com/m0", MediaContentType0: "image/jpeg", MediaUrl1: "http://insecure/m1", MediaUrl2: "https://api.twilio.com/m2" }),
    );
    expect(mediaFrom(p)).toEqual([
      { url: "https://api.twilio.com/m0", contentType: "image/jpeg" },
      { url: "https://api.twilio.com/m2", contentType: "application/octet-stream" },
    ]);
    expect(mediaFrom(new Map([["NumMedia", "999"]]))).toEqual([]);
    expect(mediaFrom(new Map())).toEqual([]);
  });

  it("answers with empty TwiML", async () => {
    const res = twimlResponse();
    expect(res.headers.get("content-type")).toBe("text/xml; charset=utf-8");
    expect(await res.text()).toBe(EMPTY_TWIML);
  });
});

describe("unsubscribing", () => {
  let db: Db;
  const key = Buffer.alloc(32, 3);
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  afterEach(async () => {
    await db.close();
  });

  async function sentEmail(to = "jane@gmail.com") {
    const [p] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ($1, 'website') returning id", [to]);
    const id = await queueMessage(db, { personId: p.id, channel: "email", purpose: "automated", to, fromAddress: "info@spiralny.com", subject: "x", bodyText: "x", senderId: null });
    return { id, personId: p.id };
  }

  it("shows the address half-hidden, changes nothing on view, and unsubscribes on the button", async () => {
    const { id, personId } = await sentEmail();
    const token = unsubscribeToken(id, key);
    expect(await describeUnsubscribe(db, token, key)).toEqual({ status: "ok", masked: "j•••@gmail.com" });
    expect(await db.query("select * from spiral.suppressions")).toEqual([]);
    expect(await unsubscribe(db, token, key)).toEqual({ status: "ok", masked: "j•••@gmail.com" });
    expect(await db.query("select channel, address, reason, detail from spiral.suppressions")).toEqual([
      { channel: "email", address: "jane@gmail.com", reason: "unsubscribed", detail: "Unsubscribe link" },
    ]);
    expect(await db.query("select kind, data from spiral.lead_events where person_id = $1", [personId])).toEqual([
      { kind: "opted_out", data: { channel: "email", reason: "unsubscribed" } },
    ]);
    // Twice (the mail app's one-click and then the page) is fine.
    expect(await unsubscribe(db, token, key)).toEqual({ status: "already", masked: "j•••@gmail.com" });
    expect(await describeUnsubscribe(db, token, key)).toMatchObject({ status: "already" });
  });

  it("refuses made-up tokens and tokens for texts", async () => {
    expect(await unsubscribe(db, "x".repeat(43), key)).toEqual({ status: "invalid" });
    const [p] = await db.query<{ id: string }>("insert into spiral.people (phone, origin) values ('9175550134', 'website') returning id");
    const textId = await queueMessage(db, { personId: p.id, channel: "sms", purpose: "automated", to: "+19175550134", bodyText: "x", senderId: null });
    expect(await unsubscribe(db, unsubscribeToken(textId, key), key)).toEqual({ status: "invalid" });
    const { id } = await sentEmail("other@x.com");
    expect(await unsubscribe(db, unsubscribeToken(id, Buffer.alloc(32, 9)), key)).toEqual({ status: "invalid" });
  });

  it("masks addresses", () => {
    expect(maskEmail("jane@gmail.com")).toBe("j•••@gmail.com");
    expect(maskEmail("nope")).toBe("your address");
  });
});
