/**
 * Calls: a call from a new number makes one lead (and stops automations waiting on a reply); who
 * gets rung; answered, missed and voicemail; the team's text; recordings queued once; calling out
 * follows the texting switch and needs your cell; a connected call is the team's first contact;
 * and the TwiML is well formed and escaped.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";
import type { Storage } from "@/lib/storage";
import { NEEDS_REPLY_SQL } from "@/lib/leads/attention";
import { attachmentSource } from "@/lib/leads/message-files";
import { receiveSms } from "@/lib/messaging/inbound";
import { storeRecordings } from "./recordings";
import {
  callsWithoutALead,
  createOutboundCall,
  dialEnded,
  mayCall,
  outboundPlaced,
  outboundStatus,
  recordingReady,
  resultOf,
  ringTargets,
  settleCalls,
  startInboundCall,
  voicemailEnded,
  withheld,
} from "./store";
import { dial, record, say, twiml } from "./twiml";

const MARCEL = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const SID = (n: number) => `CA${String(n).padStart(32, "0")}`;
const REC = (n: number) => `RE${String(n).padStart(32, "0")}`;

describe("calls", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await db.query(
      `insert into spiral.profiles (user_id, email, full_name, role, cell_phone, text_alerts) values
        ($1, 'marcel@spiralny.com', 'Marcel', 'owner', '+16465550101', true), ($2, 'sam@spiralny.com', 'Sam', 'team', '+16465550102', true)`,
      [MARCEL, SAM],
    );
  });

  it("a call from a new number makes one lead, rings everyone with a cell, and stops reply-waiting automations", async () => {
    const a = await startInboundCall(db, { callSid: SID(1), from: "+19175550123", to: "+16465510590" });
    expect(a.personId).toBeTruthy();
    expect(a.ringTo.sort()).toEqual(["+16465550101", "+16465550102"]);
    expect(a.settings.ringSeconds).toBe(25);
    // Twilio asking again is the same call.
    const again = await startInboundCall(db, { callSid: SID(1), from: "+19175550123", to: "+16465510590" });
    expect(again.messageId).toBe(a.messageId);
    const b = await startInboundCall(db, { callSid: SID(2), from: "+19175550123", to: "+16465510590" });
    expect(b.personId).toBe(a.personId);
    expect(await db.query("select count(*)::int as n from spiral.people")).toEqual([{ n: 1 }]);
    expect((await db.query<{ type: string }>("select type from spiral.automation_events order by id")).map((e) => e.type)).toEqual(["lead.created", "message.received", "message.received"]);
    // A withheld number is a call, never a lead: the words, or the words spelled on a keypad.
    for (const [i, from] of ["anonymous", "Unknown", "+266696687", "86282452253", "7378742833", "2562533", "8656696", "464", ""].entries()) {
      const anon = await startInboundCall(db, { callSid: SID(100 + i), from, to: "+16465510590" });
      expect(anon.personId, from).toBeNull();
    }
    expect(withheld("+19175550123")).toBe(false);
    expect(await db.query("select count(*)::int as n from spiral.people")).toEqual([{ n: 1 }]);
  });

  it("rings the assignee first, then the chosen person, then everyone", async () => {
    const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (phone, origin, assigned_to) values ('9175550123', 'manual', $1) returning id", [SAM]);
    const calls = DEFAULT_SETTINGS.calls;
    expect(await ringTargets(db, id, calls)).toEqual(["+16465550102"]);
    expect(await ringTargets(db, null, { ...calls, ringUserId: MARCEL })).toEqual(["+16465550101"]);
    await db.query("update spiral.profiles set cell_phone = null where user_id = $1", [SAM]);
    expect(await ringTargets(db, id, { ...calls, ringUserId: MARCEL })).toEqual(["+16465550101"]);
  });

  it("answered, or missed: the voicemail, the team's text (once), and the recordings queued once", async () => {
    const answered = await startInboundCall(db, { callSid: SID(10), from: "+19175550123", to: "+16465510590" });
    expect(await dialEnded(db, answered.messageId, { status: "completed", duration: "95" })).toBe("done");
    expect(await recordingReady(db, { messageId: answered.messageId, recordingSid: REC(1), kind: "call", status: "completed", duration: "95" })).toBe(true);
    expect(await recordingReady(db, { messageId: answered.messageId, recordingSid: REC(1), kind: "call", status: "completed", duration: "95" })).toBe(false);
    expect(await recordingReady(db, { messageId: answered.messageId, recordingSid: REC(2), kind: "call", status: "absent", duration: "0" })).toBe(false);

    const missed = await startInboundCall(db, { callSid: SID(11), from: "+19175550124", to: "+16465510590" });
    expect(await dialEnded(db, missed.messageId, { status: "no-answer", duration: "0" })).toBe("voicemail");
    await voicemailEnded(db, missed.messageId, { duration: "42", appUrl: "https://os.spiralny.com" });
    await voicemailEnded(db, missed.messageId, { duration: "42", appUrl: "https://os.spiralny.com" }); // Twilio asking twice
    const rows = await db.query<{ call_result: string; call_seconds: number; call_state: string }>(
      "select call_result, call_seconds, call_state from spiral.messages where channel = 'call' order by created_at",
    );
    expect(rows).toEqual([
      { call_result: "answered", call_seconds: 95, call_state: "ended" },
      { call_result: "voicemail", call_seconds: 0, call_state: "ended" },
    ]);
    const alerts = await db.query<{ body_text: string }>("select body_text from spiral.messages where purpose = 'alert'");
    expect(alerts).toHaveLength(2); // one per team member, once
    expect(alerts[0].body_text).toMatch(/^Spiral OS: missed call from \(917\) 555-0124: they left a voicemail \(42 s\)\. https:\/\/os\.spiralny\.com\/leads\//);
    expect(await db.query("select kind, duration_secs, status from spiral.call_recordings")).toEqual([{ kind: "call", duration_secs: 95, status: "queued" }]);
    expect(resultOf("busy", 0)).toBe("busy");
    // A phone's own voicemail answered, the screen wasn't passed: "completed", but never connected.
    expect(resultOf("completed", 30, "false")).toBe("no_answer");
    expect(resultOf("completed", 30, "true")).toBe("answered");
    const screened = await startInboundCall(db, { callSid: SID(12), from: "+19175550125", to: "+16465510590" });
    expect(await dialEnded(db, screened.messageId, { status: "completed", duration: "31", bridged: "false" })).toBe("voicemail");
    expect(resultOf("completed", 0)).toBe("no_answer");
  });

  it("calling out: follows the texting switch, needs your cell, rings you first, and a connected call is first contact", async () => {
    const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (phone, full_name, origin, stage) values ('9175550199', 'Jane Roe', 'manual', 'new') returning id");
    const base = { personId: id, userId: MARCEL, envAllowlist: undefined };
    expect(await mayCall(db, { ...base, mode: "outbox" })).toEqual({ ok: false, error: "Calling leads is switched off here (it follows the Texts switch in Settings)." });
    expect(await mayCall(db, { ...base, mode: "allowlist" })).toEqual({ ok: false, error: "Test mode: only the team's own numbers and the test list can be called." });
    await writeSettings(db, null, { ...DEFAULT_SETTINGS, testAddresses: ["+19175550199"] });
    expect(await mayCall(db, { ...base, mode: "allowlist" })).toEqual({ ok: true, to: "+19175550199", cell: "+16465550101" });
    // "Do not call" (from HighLevel) holds for a call made by hand.
    await db.query("insert into spiral.suppressions (channel, address, reason) values ('call', '+19175550199', 'imported')");
    expect(await mayCall(db, { ...base, mode: "live" })).toMatchObject({ ok: false, error: expect.stringContaining("asked not to be called (opted out in HighLevel)") });
    await db.query("delete from spiral.suppressions where channel = 'call'");
    await db.query("update spiral.profiles set cell_phone = null where user_id = $1", [SAM]);
    expect(await mayCall(db, { ...base, userId: SAM, mode: "live" })).toMatchObject({ ok: false, error: expect.stringContaining("Add your cell") });

    const m = await createOutboundCall(db, { personId: id, userId: MARCEL, to: "+19175550199", from: "+16465510590" });
    await outboundPlaced(db, m, { sid: SID(20) });
    await outboundStatus(db, m, { status: "in-progress" });
    expect((await db.query<{ call_state: string }>("select call_state from spiral.messages where id = $1", [m]))[0].call_state).toBe("calling_them");
    expect(await dialEnded(db, m, { status: "completed", duration: "300" })).toBe("done");
    await outboundStatus(db, m, { status: "completed" });
    expect((await db.query("select call_result, call_seconds, call_state, status from spiral.messages where id = $1", [m]))[0]).toEqual({
      call_result: "answered",
      call_seconds: 300,
      call_state: "ended",
      status: "sent",
    });
    expect((await db.query<{ stage: string; first_contacted_at: Date | null }>("select stage, first_contacted_at from spiral.people where id = $1", [id]))[0]).toMatchObject({
      stage: "contacted",
      first_contacted_at: expect.any(Date),
    });

    // Your phone never answered: nobody else was rung, nothing counted.
    const [{ id: other }] = await db.query<{ id: string }>("insert into spiral.people (phone, origin, stage) values ('9175550198', 'manual', 'new') returning id");
    const m2 = await createOutboundCall(db, { personId: other, userId: MARCEL, to: "+19175550198", from: "+16465510590" });
    await outboundPlaced(db, m2, { sid: SID(21) });
    await outboundStatus(db, m2, { status: "no-answer" });
    expect((await db.query("select call_result, call_state from spiral.messages where id = $1", [m2]))[0]).toEqual({ call_result: "canceled", call_state: "ended" });
    expect((await db.query<{ stage: string }>("select stage from spiral.people where id = $1", [other]))[0].stage).toBe("new");
    // Twilio refused: failed, with the reason.
    const m3 = await createOutboundCall(db, { personId: other, userId: MARCEL, to: "+19175550198", from: "+16465510590" });
    await outboundPlaced(db, m3, { error: "Twilio returned HTTP 400: 21217" });
    expect((await db.query("select status, call_result from spiral.messages where id = $1", [m3]))[0]).toEqual({ status: "failed", call_result: "failed" });
  });

  it("TwiML: escaped words, dual recording from the answer, the voicemail", () => {
    const x = twiml(
      say("Thanks for calling SPiRALNY & co. <b>") +
        dial({ numbers: [{ to: "+16465550101" }, { to: "+19175550123", url: "https://os.spiralny.com/w?m=1&x=2" }], ringFor: 25, action: "https://a/after?m=1", recordingStatusCallback: "https://a/rec?m=1" }) +
        record({ action: "https://a/vm?m=1", recordingStatusCallback: "https://a/rec?m=1&kind=voicemail" }),
    );
    expect(x).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><Response>/);
    expect(x).toContain("Thanks for calling SPiRALNY &amp; co. &lt;b&gt;");
    expect(x).toContain('record="record-from-answer-dual"');
    expect(x).not.toContain("answerOnBridge"); // only works when <Dial> comes first; the notice comes first
    expect(x).toContain('timeout="20"'); // Twilio adds 5 seconds
    expect(x).toContain('<Number url="https://os.spiralny.com/w?m=1&amp;x=2" method="POST">+19175550123</Number>');
    expect(x).toContain('<Record maxLength="120"');
    expect(x).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
  });

  it("recordings: downloaded, kept on the call, then deleted from Twilio; failures retried, then given up", async () => {
    const call = await startInboundCall(db, { callSid: SID(30), from: "+19175550123", to: "+16465510590" });
    await dialEnded(db, call.messageId, { status: "completed", duration: "60" });
    await recordingReady(db, { messageId: call.messageId, recordingSid: REC(30), kind: "call", status: "completed", duration: "60" });
    const files = new Map<string, Uint8Array>();
    const storage: Storage = { kind: "local", put: async (k, b) => void files.set(k, b), get: async (k) => (files.get(k) as Uint8Array<ArrayBuffer>) ?? null, remove: async (k) => void files.delete(k) };
    const seen: string[] = [];
    let downFails = 0;
    const fetchFn = (async (url: string, init: RequestInit = {}) => {
      seen.push(`${init.method ?? "GET"} ${url.replace("https://api.twilio.com/2010-04-01/Accounts/AC1", "")}`);
      expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("SK1:secret").toString("base64")}`);
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (downFails > 0) {
        downFails--;
        return new Response("busy", { status: 503 });
      }
      return new Response(Uint8Array.from([0xff, 0xfb, 1, 2]), { headers: { "content-type": "audio/mpeg" } });
    }) as typeof fetch;
    const voice = { accountSid: "AC1", apiKeySid: "SK1", apiKeySecret: "secret", number: "+16465510590" };
    expect(await storeRecordings({ db, storage, fetch: fetchFn, voice })).toEqual({ stored: 1, deleted: 1, failed: 0 });
    expect(seen).toEqual([`GET /Recordings/${REC(30)}.mp3`, `DELETE /Recordings/${REC(30)}.json`]);
    const [a] = await db.query<{ filename: string; content_type: string; size_bytes: number; storage_path: string }>("select filename, content_type, size_bytes, storage_path from spiral.message_attachments where message_id = $1", [call.messageId]);
    expect(a).toMatchObject({ filename: "Call recording.mp3", content_type: "audio/mpeg", size_bytes: 4 });
    expect(files.has(a.storage_path)).toBe(true);
    expect(await storeRecordings({ db, storage, fetch: fetchFn, voice })).toEqual({ stored: 0, deleted: 0, failed: 0 });

    // Not there yet (Twilio can say it's ready a moment early): tried again, then kept.
    await recordingReady(db, { messageId: call.messageId, recordingSid: REC(32), kind: "voicemail", status: "completed", duration: "8" });
    const notYet = (async (url: string, init: RequestInit = {}) =>
      url.endsWith(".mp3") && notYetCount++ === 0 ? new Response("not found", { status: 404 }) : fetchFn(url, init)) as typeof fetch;
    let notYetCount = 0;
    expect(await storeRecordings({ db, storage, fetch: notYet, voice })).toMatchObject({ failed: 1 });
    expect(await storeRecordings({ db, storage, fetch: notYet, voice, now: () => new Date(Date.now() + 2 * 60_000) })).toMatchObject({ stored: 1 });

    // A download that keeps failing: tried again later, then given up.
    await recordingReady(db, { messageId: call.messageId, recordingSid: REC(31), kind: "voicemail", status: "completed", duration: "5" });
    downFails = 99;
    let clock = Date.now();
    for (let i = 0; i < 5; i++) {
      await storeRecordings({ db, storage, fetch: fetchFn, voice, now: () => new Date(clock) });
      clock += 2 * 3600_000;
    }
    expect((await db.query<{ status: string; attempts: number }>("select status, attempts from spiral.call_recordings where recording_sid = $1", [REC(31)]))[0]).toEqual({ status: "failed", attempts: 5 });
  });

  it("a caller who hangs up during the greeting is a missed call; calls Twilio never finished end", async () => {
    const call = await startInboundCall(db, { callSid: SID(40), from: "+19175550123", to: "+16465510590" });
    expect(await dialEnded(db, call.messageId, { status: "no-answer", duration: "0" })).toBe("voicemail");
    expect(await settleCalls(db, { appUrl: null })).toBe(0); // still leaving one, maybe
    expect(await settleCalls(db, { appUrl: null, now: new Date(Date.now() + 6 * 60_000) })).toBe(1);
    expect((await db.query("select call_result, call_state from spiral.messages where id = $1", [call.messageId]))[0]).toEqual({ call_result: "no_answer", call_state: "ended" });
    expect(await db.query("select count(*)::int as n from spiral.messages where purpose = 'alert'")).toEqual([{ n: 2 }]);
    const stuck = await startInboundCall(db, { callSid: SID(41), from: "+19175550124", to: "+16465510590" });
    expect(await settleCalls(db, { appUrl: null, now: new Date(Date.now() + 3 * 3600_000) })).toBe(1);
    expect((await db.query("select call_state from spiral.messages where id = $1", [stuck.messageId]))[0]).toEqual({ call_state: "ended" });
  });
  it("a teammate's own cell is never a lead: calling in rings the others, a text back alerts nobody", async () => {
    const c = await startInboundCall(db, { callSid: SID(50), from: "+16465550101", to: "+16465510590" });
    expect(c.personId).toBeNull();
    expect(c.ringTo).toEqual(["+16465550102"]);
    const t = await receiveSms(db, { sid: `SM${"5".repeat(32)}`, from: "+16465550102", to: "+16465510590", body: "On it", media: [], optOutType: null }, { appUrl: null });
    expect(t.status).toBe("ignored");
    expect(await db.query("select 1 from spiral.people")).toEqual([]);
    expect(await db.query("select 1 from spiral.messages where purpose = 'alert'")).toEqual([]);
    // A teammate's own call isn't listed with the hidden callers.
    expect(await callsWithoutALead(db)).toEqual([]);
  });

  it("a voicemail from a hidden or toll-free number texts the team and plays in Settings; a removed lead's alerts nobody", async () => {
    for (const [i, from] of ["anonymous", "+18005550199"].entries()) {
      const c = await startInboundCall(db, { callSid: SID(60 + i), from, to: "+16465510590" });
      expect(c.personId).toBeNull();
      await dialEnded(db, c.messageId, { status: "no-answer", duration: "0" });
      await voicemailEnded(db, c.messageId, { duration: "45", appUrl: "https://os.spiralny.com" });
      await recordingReady(db, { messageId: c.messageId, recordingSid: REC(60 + i), kind: "voicemail", status: "completed", duration: "45" });
    }
    const alerts = await db.query<{ body_text: string }>("select body_text from spiral.messages where purpose = 'alert' order by created_at, body_text");
    expect(alerts.map((a) => a.body_text)).toEqual([
      "Spiral OS: missed call from a hidden number: they left a voicemail (45 s). https://os.spiralny.com/settings/calls#calls-without-a-lead",
      "Spiral OS: missed call from a hidden number: they left a voicemail (45 s). https://os.spiralny.com/settings/calls#calls-without-a-lead",
      "Spiral OS: missed call from (800) 555-0199: they left a voicemail (45 s). https://os.spiralny.com/settings/calls#calls-without-a-lead",
      "Spiral OS: missed call from (800) 555-0199: they left a voicemail (45 s). https://os.spiralny.com/settings/calls#calls-without-a-lead",
    ]);
    const files = new Map<string, Uint8Array>();
    const storage: Storage = { kind: "local", put: async (k, b) => void files.set(k, b), get: async (k) => (files.get(k) as Uint8Array<ArrayBuffer>) ?? null, remove: async () => {} };
    const fetchFn = (async (_url: string, init: RequestInit = {}) => (init.method === "DELETE" ? new Response(null, { status: 204 }) : new Response(Uint8Array.from([1, 2, 3])))) as typeof fetch;
    await storeRecordings({ db, storage, fetch: fetchFn, voice: { accountSid: "AC1", apiKeySid: "SK1", apiKeySecret: "s", number: "+16465510590" } });
    const listed = await callsWithoutALead(db);
    expect(listed.map((c) => [c.from, c.result, Boolean(c.voicemail)])).toEqual([
      ["(800) 555-0199", "voicemail", true],
      ["Hidden number", "voicemail", true],
    ]);
    expect(await attachmentSource(db, listed[0].id, listed[0].voicemail!.id)).toMatchObject({ kind: "stored", filename: "Voicemail.mp3" });

    // A lead the team removed: their call is kept, but nobody is texted (as with their texts).
    const r = await startInboundCall(db, { callSid: SID(70), from: "+19175550124", to: "+16465510590" });
    await db.query("update spiral.people set removed_at = now() where id = $1", [r.personId]);
    await dialEnded(db, r.messageId, { status: "no-answer", duration: "0" });
    await voicemailEnded(db, r.messageId, { duration: "30", appUrl: null });
    expect(await db.query("select count(*)::int as n from spiral.messages where purpose = 'alert'")).toEqual([{ n: 4 }]);
  });

  it("keeps each recording once, even when the webhook's try and the minute's tick run together", async () => {
    const call = await startInboundCall(db, { callSid: SID(80), from: "+19175550123", to: "+16465510590" });
    await dialEnded(db, call.messageId, { status: "completed", duration: "60" });
    await recordingReady(db, { messageId: call.messageId, recordingSid: REC(80), kind: "call", status: "completed", duration: "60" });
    const files = new Map<string, Uint8Array>();
    const storage: Storage = { kind: "local", put: async (k, b) => void files.set(k, b), get: async (k) => (files.get(k) as Uint8Array<ArrayBuffer>) ?? null, remove: async (k) => void files.delete(k) };
    let downloads = 0;
    const fetchFn = (async (_url: string, init: RequestInit = {}) => {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      downloads++;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(Uint8Array.from([0xff, 0xfb, 1, 2]), { headers: { "content-type": "audio/mpeg" } });
    }) as typeof fetch;
    const voice = { accountSid: "AC1", apiKeySid: "SK1", apiKeySecret: "secret", number: "+16465510590" };
    await Promise.all([storeRecordings({ db, storage, fetch: fetchFn, voice }), storeRecordings({ db, storage, fetch: fetchFn, voice })]);
    expect(downloads).toBe(1);
    expect(await db.query("select count(*)::int as n from spiral.message_attachments where message_id = $1", [call.messageId])).toEqual([{ n: 1 }]);
  });

  it("a call that never reached the lead doesn't answer their message; one they picked up does", async () => {
    const r = await receiveSms(db, { sid: `SM${"2".repeat(32)}`, from: "+19175550150", to: "+16465510590", body: "Can someone call me?", media: [], optOutType: null }, { appUrl: null });
    const needs = async () => (await db.query<{ v: boolean }>(`select ${NEEDS_REPLY_SQL} as v from spiral.people p where p.id = $1`, [r.personId]))[0].v;
    expect(await needs()).toBe(true);
    const m = await createOutboundCall(db, { personId: r.personId!, userId: MARCEL, to: "+19175550150", from: "+16465510590" });
    await outboundPlaced(db, m, { sid: SID(90) });
    await outboundStatus(db, m, { status: "no-answer" }); // your own cell never answered
    expect(await needs()).toBe(true);
    const m2 = await createOutboundCall(db, { personId: r.personId!, userId: MARCEL, to: "+19175550150", from: "+16465510590" });
    await outboundPlaced(db, m2, { sid: SID(91) });
    await dialEnded(db, m2, { status: "completed", duration: "120" });
    expect(await needs()).toBe(false);
  });
});
