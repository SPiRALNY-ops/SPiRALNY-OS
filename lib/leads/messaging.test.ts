/**
 * Leads' conversations on embedded Postgres: what the composer allows and refuses, how a message
 * is written (merge fields, signature, threading), scheduling, quiet hours, resending, canceling,
 * reading, tags, opt-outs, and unread replies on the board.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { suppress } from "@/lib/messaging/outbox";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";
import { smsSegments } from "@/lib/messaging/sms";
import { writeMarker } from "@/lib/sync/lease";
import { unreadConversations } from "./attention";
import { readBoard, readList } from "./queries";
import type { Filters } from "./types";
import {
  addTag,
  allTags,
  cancelScheduled,
  markRead,
  markUnread,
  nextMorning,
  personTags,
  queueFromComposer,
  queueResend,
  readConversation,
  removeTag,
  setDone,
  setOptOut,
  type SendContext,
  type SendInput,
} from "./messaging";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const NY = "America/New_York";
const AFTERNOON = new Date("2026-12-02T20:00:00Z"); // Wed 3 PM in New York
const LIVE = { email: "live", sms: "live" } as const;

let db: Db;
let jane: string;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: LIVE });
  await db.query("insert into spiral.profiles (user_id, email, full_name, role, email_signature) values ($1, 'owner@example.com', 'Marcel Bellucci', 'owner', 'Marcel Bellucci\nSpiral NY')", [ME]);
  await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'sam@spiralny.com', 'Sam Lee', 'team')", [SAM]);
  [{ id: jane }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, plan) values ('Jane Doe', 'Jane@X.com', '9175550134', 'website', '100%') returning id",
  );
});
afterEach(async () => {
  await db.close();
});

const ctx = (over: Partial<SendContext> = {}): SendContext => ({
  ceiling: LIVE,
  connected: { email: true, sms: true },
  timeZone: NY,
  now: AFTERNOON,
  mailSender: "info@spiralny.com",
  ...over,
});
const input = (over: Partial<SendInput> = {}): SendInput => ({
  id: jane,
  channel: "sms",
  subject: null,
  body: "Hi {{first_name}}, it's {{my_first_name}} from Spiral NY.",
  templateId: null,
  replyToId: null,
  sendAt: null,
  sendDuringQuietHours: false,
  ...over,
});
const message = async (id: string) => (await db.query<Record<string, unknown>>("select * from spiral.messages where id = $1", [id]))[0];

describe("writing a message", () => {
  it("queues a text with the merge fields filled, from the person writing it", async () => {
    const r = await queueFromComposer(db, ME, input(), ctx());
    expect(r).toMatchObject({ ok: true, scheduled: false });
    const m = await message((r as { messageId: string }).messageId);
    expect(m).toMatchObject({
      channel: "sms",
      direction: "out",
      status: "queued",
      purpose: "conversation",
      to_address: "+19175550134",
      body_text: "Hi Jane, it's Marcel from Spiral NY.",
      sender_id: ME,
      quiet_hours: "defer",
    });
  });

  it("writes an email with the signature, as text and HTML, from '<first name> from Spiral NY'", async () => {
    const r = await queueFromComposer(db, ME, input({ channel: "email", subject: "Your {{plan}}", body: "Hi {{first_name}},\n\nSee https://spiralny.com." }), ctx());
    const m = await message((r as { messageId: string }).messageId);
    expect(m).toMatchObject({
      to_address: "jane@x.com",
      from_address: "info@spiralny.com",
      from_name: "Marcel from Spiral NY",
      subject: "Your 100% plan",
      body_text: "Hi Jane,\n\nSee https://spiralny.com.\n\nMarcel Bellucci\nSpiral NY",
      rfc_message_id: `<${m.id}@spiralny.com>`,
      thread_key: null,
    });
    expect(m.body_html).toContain('<a href="https://spiralny.com">https://spiralny.com</a>');
    expect(m.body_html).toContain("Marcel Bellucci<br>Spiral NY");
  });

  it("replies in the lead's thread with Re: and the References chain", async () => {
    const [prior] = await db.query<{ id: string }>(
      `insert into spiral.messages (person_id, channel, direction, status, subject, body_text, thread_key, rfc_message_id, references_header, provider, provider_id)
       values ($1, 'email', 'in', 'received', 'Joining Spiral', 'Is it still open?', 'th1', '<j2@x.com>', '<ours1@spiralny.com>', 'gmail', 'g1') returning id`,
      [jane],
    );
    const r = await queueFromComposer(db, ME, input({ channel: "email", subject: null, body: "Yes!", replyToId: prior.id }), ctx());
    expect(await message((r as { messageId: string }).messageId)).toMatchObject({
      subject: "Re: Joining Spiral",
      thread_key: "th1",
      in_reply_to: "<j2@x.com>",
      references_header: "<ours1@spiralny.com> <j2@x.com>",
    });
    // Another lead's email can't be replied to from here.
    const [other] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('o@x.com', 'website') returning id");
    expect(await queueFromComposer(db, ME, input({ id: other.id, channel: "email", subject: "x", body: "x", replyToId: prior.id }), ctx())).toMatchObject({
      ok: false,
      error: "That email can't be replied to any more. Start a new one instead.",
    });
  });

  it("asks for a subject on a new email, and for words", async () => {
    expect(await queueFromComposer(db, ME, input({ channel: "email", subject: "  ", body: "x" }), ctx())).toMatchObject({ ok: false, error: "Add a subject." });
    expect(await queueFromComposer(db, ME, input({ body: "   " }), ctx())).toMatchObject({ ok: false, error: "Write something first." });
  });

  it("refuses a blank merge field instead of sending 'Hi ,'", async () => {
    await db.query("update spiral.people set full_name = null where id = $1", [jane]);
    expect(await queueFromComposer(db, ME, input({ body: "Hi {{first_name}}," }), ctx())).toMatchObject({ ok: false, error: expect.stringContaining("{{first_name}} is blank") });
    expect(await queueFromComposer(db, ME, input({ body: "Hi {{first_name|there}}," }), ctx())).toMatchObject({ ok: true });
  });

  it("says why it can't send: no address, a bad number, an opt-out, paused, not connected", async () => {
    const [noContact] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('only@email.com', 'website') returning id");
    expect(await queueFromComposer(db, ME, input({ id: noContact.id }), ctx())).toMatchObject({ ok: false, error: "Add their mobile number first." });
    await db.query("update spiral.people set phone = '5550134' where id = $1", [noContact.id]);
    expect(await queueFromComposer(db, ME, input({ id: noContact.id }), ctx())).toMatchObject({ ok: false, error: "Their number can't get texts." });

    await suppress(db, { channel: "sms", address: "+19175550134", reason: "stop" });
    expect(await queueFromComposer(db, ME, input(), ctx())).toMatchObject({ ok: false, code: "opted_out", error: "They opted out of texts (replied STOP). Nothing was sent." });

    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: LIVE, paused: true });
    expect(await queueFromComposer(db, ME, input({ channel: "email", subject: "s", body: "b" }), ctx())).toMatchObject({ ok: false, code: "paused" });
    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: LIVE });
    expect(await queueFromComposer(db, ME, input({ channel: "email", subject: "s", body: "b" }), ctx({ connected: { email: false, sms: true } }))).toMatchObject({
      ok: false,
      code: "not_connected",
    });
    // With sending switched off, it's still kept (it will show as "Not sent"), connected or not.
    await writeSettings(db, ME, DEFAULT_SETTINGS);
    expect(await queueFromComposer(db, ME, input({ channel: "email", subject: "s", body: "b" }), ctx({ connected: { email: false, sms: false } }))).toMatchObject({ ok: true });
  });

  it("refuses a lead who isn't on the board, and texts that are too long", async () => {
    await db.query("update spiral.people set removed_at = now() where id = $1", [jane]);
    expect(await queueFromComposer(db, ME, input(), ctx())).toMatchObject({ ok: false, error: expect.stringContaining("isn't on the board") });
    await db.query("update spiral.people set removed_at = null where id = $1", [jane]);
    expect(await queueFromComposer(db, ME, input({ body: "x".repeat(1601) }), ctx())).toMatchObject({ ok: false, error: "Keep a text under 1,600 characters." });
  });

  it("asks before texting in quiet hours: send anyway, or schedule for the morning", async () => {
    const night = ctx({ now: new Date("2026-12-03T02:42:00Z") }); // 9:42 PM
    expect(await queueFromComposer(db, ME, input(), night)).toEqual({
      ok: false,
      code: "quiet",
      error: "It's 9:42 PM for them. Texts usually wait until 9:00 AM.",
      quietUntil: "2026-12-03T14:00:00.000Z",
      quietLabel: "Tomorrow, 9:00 AM",
    });
    const anyway = await queueFromComposer(db, ME, input({ sendDuringQuietHours: true }), night);
    expect(await message((anyway as { messageId: string }).messageId)).toMatchObject({ quiet_hours: "ignore" });
    // Email isn't held to quiet hours.
    expect(await queueFromComposer(db, ME, input({ channel: "email", subject: "s", body: "b" }), night)).toMatchObject({ ok: true });
  });

  it("schedules for later, within limits", async () => {
    const r = await queueFromComposer(db, ME, input({ sendAt: "2026-12-03T14:00:00.000Z" }), ctx());
    expect(r).toMatchObject({ ok: true, scheduled: true });
    expect(new Date((await message((r as { messageId: string }).messageId)).send_after as string).toISOString()).toBe("2026-12-03T14:00:00.000Z");
    expect(await queueFromComposer(db, ME, input({ sendAt: "2026-12-02T20:00:30.000Z" }), ctx())).toMatchObject({ ok: false, error: "Pick a time at least a minute from now." });
    expect(await queueFromComposer(db, ME, input({ sendAt: "2027-06-01T14:00:00.000Z" }), ctx())).toMatchObject({ ok: false, error: "Pick a time within the next 90 days." });
    expect(await queueFromComposer(db, ME, input({ sendAt: "not a date" }), ctx())).toMatchObject({ ok: false });
  });

  it("uses a template: a text one is the words they edited, an HTML one goes as designed", async () => {
    const [sms] = await db.query<{ id: string }>("insert into spiral.message_templates (name, channel, body) values ('Hello', 'sms', 'Hi {{first_name}}') returning id");
    const [html] = await db.query<{ id: string }>(
      "insert into spiral.message_templates (name, channel, subject, body, format) values ('Welcome', 'email', 'Welcome', '<h1>Welcome {{first_name}}</h1>', 'html') returning id",
    );
    const t = await queueFromComposer(db, ME, input({ templateId: sms.id, body: "Hi {{first_name}}, edited" }), ctx());
    expect(await message((t as { messageId: string }).messageId)).toMatchObject({ body_text: "Hi Jane, edited", template_id: sms.id });
    await db.query("update spiral.people set full_name = 'O''Neil & Co' where id = $1", [jane]);
    const h = await queueFromComposer(db, ME, input({ channel: "email", subject: "Welcome", body: "", templateId: html.id }), ctx());
    expect(await message((h as { messageId: string }).messageId)).toMatchObject({ body_html: "<h1>Welcome O&#39;Neil</h1>", body_text: "Welcome O'Neil" });
    // A template for the other channel, or an archived one, is refused.
    expect(await queueFromComposer(db, ME, input({ templateId: html.id }), ctx())).toMatchObject({ ok: false, error: "That template isn't available any more." });
  });

  it("the next morning for scheduling: today at 9 if it's more than an hour away, else tomorrow", () => {
    expect(nextMorning(new Date("2026-12-02T12:00:00Z"), NY).toISOString()).toBe("2026-12-02T14:00:00.000Z"); // 7 AM -> 9 AM today
    expect(nextMorning(new Date("2026-12-02T13:30:00Z"), NY).toISOString()).toBe("2026-12-03T14:00:00.000Z"); // 8:30 AM -> tomorrow
    expect(nextMorning(AFTERNOON, NY).toISOString()).toBe("2026-12-03T14:00:00.000Z");
  });

  it("counts texts the way carriers do", () => {
    expect(smsSegments("")).toMatchObject({ texts: 0 });
    expect(smsSegments("a".repeat(160))).toEqual({ encoding: "GSM-7", length: 160, perText: 160, texts: 1 });
    expect(smsSegments("a".repeat(161))).toEqual({ encoding: "GSM-7", length: 161, perText: 153, texts: 2 });
    expect(smsSegments("€".repeat(80))).toMatchObject({ encoding: "GSM-7", length: 160, texts: 1 });
    expect(smsSegments("Hi 👋")).toEqual({ encoding: "UCS-2", length: 5, perText: 70, texts: 1 });
    expect(smsSegments("’".repeat(71))).toMatchObject({ encoding: "UCS-2", texts: 2, perText: 67 });
  });
});

describe("after sending", () => {
  async function sent(status: string, over: Record<string, unknown> = {}) {
    const r = await queueFromComposer(db, ME, input(), ctx());
    const id = (r as { messageId: string }).messageId;
    await db.query("update spiral.messages set status = $2, error_code = $3 where id = $1", [id, status, over.error_code ?? null]);
    return id;
  }

  it("sends again a copy of a failed, unconfirmed or held message, never of one that went", async () => {
    for (const status of ["failed", "unknown", "held"]) {
      const id = await sent(status);
      const r = await queueResend(db, SAM, { messageId: id });
      expect(r).toMatchObject({ ok: true });
      const copy = await message((r as { messageId: string }).messageId);
      expect(copy).toMatchObject({ status: "queued", sender_id: SAM, body_text: "Hi Jane, it's Marcel from Spiral NY." });
      expect((await message(id)).error_code).toBe("resent");
    }
    expect(await queueResend(db, ME, { messageId: await sent("delivered") })).toMatchObject({ ok: false, error: "That message already went out." });
    expect(await queueResend(db, ME, { messageId: await sent("failed", { error_code: "bounced" }) })).toMatchObject({ ok: false });
    const id = await sent("failed");
    await suppress(db, { channel: "sms", address: "+19175550134", reason: "stop" });
    expect(await queueResend(db, ME, { messageId: id })).toMatchObject({ ok: false, code: "opted_out" });
  });

  it("cancels a scheduled message only while it's still waiting", async () => {
    const r = await queueFromComposer(db, ME, input({ sendAt: "2026-12-03T14:00:00.000Z" }), ctx());
    const id = (r as { messageId: string }).messageId;
    expect(await cancelScheduled(db, SAM, { messageId: id })).toEqual({ ok: true });
    expect(await message(id)).toMatchObject({ status: "canceled", error: "Canceled by Sam Lee before it went out." });
    expect(await cancelScheduled(db, SAM, { messageId: id })).toMatchObject({ ok: false });
  });
});

describe("reading a conversation", () => {
  async function incoming(body: string, at: string, extra: Record<string, unknown> = {}) {
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, body_text, subject, body_html, provider, provider_id, sent_at, created_at, is_auto_reply, read_at)
       values ($1, $2, 'in', 'received', $3, $4, $5, $6, $7, $8, $8, $9, $10)`,
      [jane, extra.channel ?? "sms", body, extra.subject ?? null, extra.html ?? null, extra.provider ?? "twilio", `p${Math.random()}`, at, extra.auto ?? false, extra.read ?? null],
    );
  }

  it("shows each message's who, when and status in plain words, oldest first", async () => {
    await incoming("Hi, is it open?", "2026-12-02T15:00:00Z");
    await incoming("Yes please\n\nOn Tue, Dec 1 Marcel wrote:\n> Hi", "2026-12-02T16:00:00Z", { channel: "email", subject: "Re: Hi", html: "<p>Yes please</p>", provider: "gmail" });
    const mine = await queueFromComposer(db, ME, input({ body: "Great, call at 4?" }), ctx());
    await db.query("update spiral.messages set status = 'delivered', sent_at = '2026-12-02T17:00:00Z' where id = $1", [(mine as { messageId: string }).messageId]);
    await queueFromComposer(db, SAM, input({ body: "Following up", sendAt: "2026-12-03T14:00:00.000Z" }), ctx());
    const held = await queueFromComposer(db, ME, input({ body: "held" }), ctx());
    await db.query("update spiral.messages set status = 'held', error = 'Sending texts is switched off, so nothing was sent.', sent_at = '2026-12-02T18:00:00Z' where id = $1", [
      (held as { messageId: string }).messageId,
    ]);

    const c = await readConversation(db, jane, ME, ctx());
    expect(c!.messages.map((m) => [m.who, m.direction, m.statusLabel, m.tone, m.text])).toEqual([
      ["Jane", "in", "", "ok", "Hi, is it open?"],
      ["Jane", "in", "", "ok", "Yes please"],
      ["You", "out", "Delivered", "ok", "Great, call at 4?"],
      ["You", "out", "Not sent", "muted", "held"],
      ["Sam Lee", "out", "Scheduled for Tomorrow, 9:00 AM", "pending", "Following up"],
    ]);
    expect(c!.messages[1]).toMatchObject({ hasFullEmail: true, subject: "Re: Hi", when: "Today, 11:00 AM" });
    expect(c!.messages[3]).toMatchObject({ note: "Sending texts is switched off, so nothing was sent.", canResend: true });
    // With texts switched off, "Send again" would only hold it again, so it isn't offered.
    const off = await readConversation(db, jane, ME, ctx({ ceiling: { email: "live", sms: "outbox" } }));
    expect(off!.messages[3].canResend).toBe(false);
    expect(c!.messages[4]).toMatchObject({ canCancel: true, canResend: false });
    expect(c!.unread).toBe(2);
  });

  it("tells the composer what it may do on each channel", async () => {
    let c = await readConversation(db, jane, ME, ctx());
    expect(c!.composer).toMatchObject({
      firstName: "Jane",
      email: { address: "jane@x.com", blocked: null, mode: "live", connected: true, optedOut: null },
      sms: { address: "(917) 555-0134", blocked: null, mode: "live" },
      paused: false,
      quietUntil: null,
      reply: null,
      signature: "Marcel Bellucci\nSpiral NY",
    });
    await db.query("insert into spiral.suppressions (channel, address, reason, created_at) values ('sms', '+19175550134', 'stop', '2026-12-02T15:00:00Z')");
    c = await readConversation(db, jane, ME, ctx({ now: new Date("2026-12-03T02:42:00Z"), connected: { email: false, sms: true } }));
    expect(c!.composer.sms.blocked).toBe("They opted out of texts today (replied STOP).");
    expect(c!.composer.email.blocked).toBe("Email isn't connected yet (see Settings).");
    expect(c!.composer.quietUntil).toEqual({ at: "2026-12-03T14:00:00.000Z", label: "Tomorrow, 9:00 AM" });
  });

  it("offers the latest email to reply to", async () => {
    await incoming("Question", "2026-12-02T15:00:00Z", { channel: "email", subject: "Commission?", provider: "gmail" });
    await db.query("update spiral.messages set thread_key = 't1'");
    const c = await readConversation(db, jane, ME, ctx());
    expect(c!.composer.reply).toMatchObject({ subject: "Commission?" });
  });

  it("isn't there for someone known only from the lead sheet", async () => {
    const [sheet] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('s@x.com', 'lead_sheet') returning id");
    expect(await readConversation(db, sheet.id, ME, ctx())).toBeNull();
  });

  it("marks read, and unread again", async () => {
    await incoming("one", "2026-12-02T15:00:00Z");
    await incoming("auto", "2026-12-02T15:01:00Z", { auto: true, read: "2026-12-02T15:01:00Z" });
    await markRead(db, ME, { id: jane });
    expect((await readConversation(db, jane, ME, ctx()))!.unread).toBe(0);
    expect(await markUnread(db, ME, { id: jane })).toEqual({ ok: true });
    const c = await readConversation(db, jane, ME, ctx());
    expect(c!.messages.filter((m) => m.unread).map((m) => m.text)).toEqual(["one"]); // never the auto-reply
  });
});

describe("tags and opt-outs", () => {
  it("adds tags (reusing one whatever its case), removes them, and writes history", async () => {
    expect(await addTag(db, ME, { id: jane, name: "  100% benefits " })).toMatchObject({ ok: true });
    const again = await addTag(db, SAM, { id: jane, name: "100% BENEFITS" });
    expect(await personTags(db, jane)).toEqual([{ id: (again as { tagId: string }).tagId, name: "100% benefits" }]);
    expect(await allTags(db)).toEqual([expect.objectContaining({ name: "100% benefits", people: 1 })]);
    await removeTag(db, ME, { id: jane, tagId: (again as { tagId: string }).tagId });
    expect(await personTags(db, jane)).toEqual([]);
    expect((await db.query<{ kind: string; data: { tag: string } }>("select kind, data from spiral.lead_events where person_id = $1 order by id", [jane])).map((e) => [e.kind, e.data.tag])).toEqual([
      ["tag_added", "100% benefits"],
      ["tag_removed", "100% benefits"],
    ]);
    expect(await addTag(db, ME, { id: jane, name: "   " })).toMatchObject({ ok: false });
  });

  it("opts out and back in by hand, except a STOP, which only START can undo", async () => {
    expect(await setOptOut(db, ME, { id: jane, channel: "email", optedOut: true })).toEqual({ ok: true });
    expect(await db.query("select channel, address, reason, created_by from spiral.suppressions")).toEqual([{ channel: "email", address: "jane@x.com", reason: "by_hand", created_by: ME }]);
    expect(await setOptOut(db, ME, { id: jane, channel: "email", optedOut: false })).toEqual({ ok: true });
    expect(await db.query("select * from spiral.suppressions")).toEqual([]);

    await suppress(db, { channel: "sms", address: "+19175550134", reason: "stop" });
    expect(await setOptOut(db, ME, { id: jane, channel: "sms", optedOut: false })).toMatchObject({ ok: false, error: expect.stringContaining("START") });
    expect(await db.query("select reason from spiral.suppressions")).toEqual([{ reason: "stop" }]);
  });
});

describe("replies on the board (there's no separate Inbox)", () => {
  let sam: string;
  const clock = { today: "2026-12-02", tz: NY, now: AFTERNOON };
  const filters = (over: Partial<Filters> = {}): Filters => ({ q: "", stage: null, plan: null, source: null, state: null, origin: null, tag: null, assigned: null, show: null, ...over });
  const card = async (id: string) => {
    const board = await readBoard(db, filters(), ME, 50, clock);
    return Object.values(board.cards).flat().find((c) => c.id === id)!;
  };
  const listed = async (over: Partial<Filters>) => (await readList(db, filters(over), ME, "name", 50, clock)).rows.map((r) => r.name);

  beforeEach(async () => {
    [{ id: sam }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, assigned_to) values ('Sam Agent', 's@x.com', 'website', $1) returning id", [ME]);
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, body_text, snippet, provider, provider_id, sent_at, created_at) values
        ($1, 'sms', 'in', 'received', 'Hi', 'Hi', 'twilio', 'a', now() - interval '5 hours', now() - interval '5 hours'),
        ($2, 'email', 'in', 'received', 'Hello', 'Hello', 'gmail', 'b', now() - interval '4 hours', now() - interval '4 hours')`,
      [jane, sam],
    );
  });

  it("each card shows their last message and that it's unread; the sidebar counts those leads", async () => {
    expect(await card(sam)).toMatchObject({ unread: 1, lastMessage: { channel: "email", direction: "in", text: "Hello" } });
    expect(await card(jane)).toMatchObject({ unread: 1, lastMessage: { channel: "sms", direction: "in", text: "Hi" } });
    expect(await unreadConversations(db)).toBe(2);
  });

  it("a reply from the team becomes the last message, and opening it clears unread", async () => {
    const mine = await queueFromComposer(db, ME, input(), ctx());
    await db.query("update spiral.messages set status = 'sent', sent_at = now() - interval '1 hour' where id = $1", [(mine as { messageId: string }).messageId]);
    expect((await card(jane)).lastMessage).toMatchObject({ direction: "out", channel: "sms", by: "You" });
    await markRead(db, ME, { id: jane });
    expect((await card(jane)).unread).toBe(0);
    expect(await unreadConversations(db)).toBe(1);
  });

  it("“need a reply”: their word is the last one, read or not, until someone answers or says no reply is needed", async () => {
    // Both wrote; reading one doesn't answer it.
    expect(await listed({ show: "reply" })).toEqual(["Jane Doe", "Sam Agent"]);
    await markRead(db, ME, { id: sam });
    expect(await listed({ show: "reply" })).toEqual(["Jane Doe", "Sam Agent"]);
    // A reply from the team answers Jane; an automated email to Sam doesn't answer anyone.
    await queueFromComposer(db, ME, input(), ctx());
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, purpose, body_text, snippet, provider, sent_at, created_at)
       values ($1, 'email', 'out', 'sent', 'automated', 'Reminder', 'Reminder', 'gmail', now(), now())`,
      [sam],
    );
    expect(await listed({ show: "reply" })).toEqual(["Sam Agent"]);
    // "No reply needed" (answered on the phone) until they write again.
    await setDone(db, ME, { id: sam, done: true });
    expect(await listed({ show: "reply" })).toEqual([]);
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, body_text, snippet, provider, provider_id, sent_at, created_at)
       values ($1, 'sms', 'in', 'received', 'One more thing', 'One more thing', 'twilio', 'c', now() + interval '1 minute', now() + interval '1 minute')`,
      [sam],
    );
    expect(await listed({ show: "reply" })).toEqual(["Sam Agent"]);
    // A missed call waits on a call back; an answered one doesn't.
    await queueFromComposer(db, ME, input({ id: sam }), ctx());
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, call_result, body_text, snippet, provider, provider_id, sent_at, created_at)
       values ($1, 'call', 'in', 'received', 'no_answer', '', 'Call', 'twilio', 'CA1', now() + interval '2 minutes', now() + interval '2 minutes')`,
      [sam],
    );
    expect(await listed({ show: "reply" })).toEqual(["Sam Agent"]);
    await db.query("update spiral.messages set call_result = 'answered' where provider_id = 'CA1'");
    expect(await listed({ show: "reply" })).toEqual([]);
  });

  it("filters by tag, whatever its case (Settings, Tags links each count here)", async () => {
    expect(await addTag(db, ME, { id: sam, name: "Hot lead" })).toMatchObject({ ok: true });
    expect(await listed({ tag: "hot LEAD" })).toEqual(["Sam Agent"]);
    expect(await listed({ tag: "nobody has this" })).toEqual([]);
  });

  it("the chips: unread replies, new leads nobody has contacted, tasks due", async () => {
    expect(await listed({ show: "unread" })).toEqual(["Jane Doe", "Sam Agent"]);
    await markRead(db, ME, { id: sam });
    expect(await listed({ show: "unread" })).toEqual(["Jane Doe"]);

    // Waiting = New, never contacted, and came in after Leads went live.
    await writeMarker(db, "leads_live_at", "2026-01-01T00:00:00Z");
    expect(await listed({ show: "waiting" })).toEqual(["Jane Doe", "Sam Agent"]);
    await db.query("update spiral.people set first_contacted_at = now() where id = $1", [jane]);
    expect(await listed({ show: "waiting" })).toEqual(["Sam Agent"]);

    await db.query("insert into spiral.lead_tasks (person_id, title, due_on) values ($1, 'Call back', '2026-12-02'), ($2, 'Later', '2026-12-09')", [jane, sam]);
    expect(await listed({ show: "due" })).toEqual(["Jane Doe"]);
    // The board's columns count what the chip shows.
    expect((await readBoard(db, filters({ show: "due" }), ME, 50, clock)).total).toBe(1);
  });

  it("says who sent ours, and a person's own words come before automated email", async () => {
    // HighLevel's automation emailed Sam after Sam wrote: the card still shows Sam's words.
    await db.query(
      "insert into spiral.messages (person_id, channel, direction, status, purpose, body_text, snippet, provider, provider_id, sent_at) values ($1, 'email', 'out', 'sent', 'automated', 'Here is everything', 'Here is everything', 'highlevel', 'h1', now() - interval '1 hour')",
      [sam],
    );
    expect((await card(sam)).lastMessage).toMatchObject({ direction: "in", by: null, text: "Hello" });
    // With nothing but automated email, it's named for what it is.
    const [z] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('z@x.com', 'highlevel') returning id");
    await db.query(
      "insert into spiral.messages (person_id, channel, direction, status, purpose, subject, body_text, snippet, provider, provider_id, sent_at) values ($1, 'email', 'out', 'sent', 'automated', '✅ Welcome to SPiRALNY', 'Hi , welcome', 'Hi , welcome', 'highlevel', 'h2', now())",
      [z.id],
    );
    expect((await card(z.id)).lastMessage).toMatchObject({ by: null, automated: true, text: "✅ Welcome to SPiRALNY" });
    // Imported with no move since: how long they've been in the stage isn't known.
    expect((await card(z.id)).stageKnown).toBe(false);
    expect((await card(sam)).stageKnown).toBe(true);
  });

  it("a call is worded, and held messages and out-of-office replies are never the last message", async () => {
    await db.query("insert into spiral.messages (person_id, channel, direction, status, call_result, provider, provider_id, read_at, created_at) values ($1, 'call', 'in', 'received', 'no_answer', 'twilio', 'CA1', now(), now())", [sam]);
    expect((await card(sam)).lastMessage).toMatchObject({ channel: "call", text: "Missed call" });
    const [x] = await db.query<{ id: string }>("insert into spiral.people (email, origin) values ('x@x.com', 'website') returning id");
    await db.query(`insert into spiral.messages (person_id, channel, direction, status, body_text, error) values ($1, 'sms', 'out', 'held', 'held', 'off')`, [x.id]);
    await db.query(
      "insert into spiral.messages (person_id, channel, direction, status, body_text, is_auto_reply, provider, provider_id, read_at) values ($1, 'email', 'in', 'received', 'Away', true, 'gmail', 'oo', now())",
      [x.id],
    );
    expect(await card(x.id)).toMatchObject({ lastMessage: null, unread: 0 });
  });
});

describe("the lead's history", () => {
  it("has a line for each message that went or came, tags, opt-outs and the first-message stage move", async () => {
    const { readRecord } = await import("./queries");
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, subject, body_text, provider, provider_id, sent_at, created_at, sender_id, purpose) values
        ($1, 'email', 'in', 'received', 'Joining?', 'x', 'gmail', 'g1', '2026-12-02T15:00:00Z', '2026-12-02T15:00:00Z', null, 'conversation'),
        ($1, 'sms', 'out', 'delivered', null, 'x', 'twilio', 'SM1', '2026-12-02T16:00:00Z', '2026-12-02T16:00:00Z', $2, 'conversation'),
        ($1, 'email', 'out', 'sent', 'Welcome', 'x', 'gmail', 'g2', '2026-12-02T17:00:00Z', '2026-12-02T17:00:00Z', null, 'automated'),
        ($1, 'email', 'out', 'sent', 'From Gmail', 'x', 'gmail', 'g3', '2026-12-02T18:00:00Z', '2026-12-02T18:00:00Z', null, 'conversation'),
        ($1, 'sms', 'out', 'held', null, 'never went', null, null, null, '2026-12-02T19:00:00Z', $2, 'conversation'),
        ($1, 'email', 'in', 'received', 'Out of office', 'x', 'gmail', 'g4', '2026-12-02T19:30:00Z', '2026-12-02T19:30:00Z', null, 'conversation')`,
      [jane, SAM],
    );
    await db.query("update spiral.messages set is_auto_reply = true where provider_id = 'g4'");
    // g3 was read back from info@'s Sent: written in Gmail itself.
    await db.query("update spiral.messages set sent_outside = true where provider_id = 'g3'");
    await db.query(
      `insert into spiral.lead_events (person_id, actor_id, kind, data, at) values
        ($1, $2, 'stage', '{"from":"new","to":"contacted","reason":"message"}', '2026-12-02T16:00:01Z'),
        ($1, $2, 'tag_added', '{"tag":"100% benefits"}', '2026-12-02T16:30:00Z'),
        ($1, null, 'opted_out', '{"channel":"sms","reason":"stop"}', '2026-12-02T20:00:00Z'),
        ($1, null, 'opted_in', '{"channel":"sms","via":"text"}', '2026-12-02T20:30:00Z')`,
      [jane, SAM],
    );
    const rec = await readRecord(db, jane, ME, { today: "2026-12-02", tz: NY });
    expect(rec!.history.map((h) => `${h.actor} ${h.text}`)).toEqual([
      "Spiral OS started texts again (they texted START)",
      "Spiral OS stopped texts to them (they replied STOP)",
      "Spiral NY emailed them from Gmail: “From Gmail”",
      "Spiral OS emailed them: “Welcome”",
      "Sam Lee tagged them “100% benefits”",
      "Sam Lee moved them from New to Contacted with the first message",
      "Sam Lee texted them",
      "They emailed: “Joining?”",
    ]);
  });
});
