/**
 * Messages coming in: texts (new leads from new numbers, one lead per number, duplicates, STOP and
 * START, alerts to the team) and email read from info@ (what's kept, what's skipped, bounces,
 * out-of-office replies, emails sent from Gmail itself, and Gmail's history running out).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { HistoryExpired, type GmailFullMessage, type Mailbox } from "@/lib/sources/gmail-workspace";
import { readMarker, writeMarker } from "@/lib/sync/lease";
import { importMail, isAutoReply, optOutIntent, receiveSms, type InboundSms } from "./inbound";
import { queueMessage } from "./outbox";
import { buildHistory, type EventRow } from "@/lib/leads/history";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => {
  await db.close();
});

const sms = (over: Partial<InboundSms> = {}): InboundSms => ({
  sid: `SM${Math.random().toString(36).slice(2)}`,
  from: "+19175550134",
  to: "+16465510590",
  body: "Hi, is the 100% plan still open?",
  media: [],
  optOutType: null,
  ...over,
});
const people = () => db.query<{ id: string; phone: string; origin: string; stage: string }>("select id, phone, origin, stage from spiral.people order by first_seen_at");
const messages = (where = "true") =>
  db.query<Record<string, unknown>>(`select person_id, channel, direction, status, purpose, to_address, body_text, is_auto_reply, read_at, subject, thread_key from spiral.messages where ${where} order by created_at, id`);
const suppressions = () => db.query("select channel, address, reason from spiral.suppressions order by channel, address");

async function teammate(id: string, email: string, cell: string | null, role = "team", alerts = true) {
  await db.query("insert into spiral.profiles (user_id, email, role, cell_phone, text_alerts) values ($1, $2, $3, $4, $5)", [id, email, role, cell, alerts]);
}

describe("incoming texts", () => {
  it("a new number becomes a new lead on the board, with the text in its conversation", async () => {
    const r = await receiveSms(db, sms(), { appUrl: "https://os.spiralny.com" });
    expect(r.status).toBe("stored");
    const [p] = await people();
    expect(p).toMatchObject({ phone: "9175550134", origin: "phone", stage: "new" });
    expect(await messages("direction = 'in'")).toEqual([
      expect.objectContaining({ person_id: p.id, channel: "sms", direction: "in", status: "received", body_text: "Hi, is the 100% plan still open?", read_at: null }),
    ]);
    expect(await db.query("select kind, data from spiral.lead_events where person_id = $1", [p.id])).toEqual([{ kind: "created", data: { via: "phone" } }]);
  });

  it("matches a known lead however their number was written", async () => {
    const [known] = await db.query<{ id: string }>("insert into spiral.people (full_name, phone, origin) values ('Jane', '9175550134', 'website') returning id");
    const r = await receiveSms(db, sms({ from: "+1 (917) 555-0134" }), { appUrl: null });
    expect(r.personId).toBe(known.id);
    expect(await people()).toHaveLength(1);
  });

  it("puts someone known only from the old lead sheet on the board", async () => {
    await db.query("insert into spiral.people (phone, origin) values ('9175550134', 'lead_sheet')");
    await receiveSms(db, sms(), { appUrl: null });
    expect(await people()).toEqual([expect.objectContaining({ origin: "phone", stage: "new" })]);
  });

  it("drops Twilio's repeat of the same webhook", async () => {
    const m = sms({ sid: "SMdup" });
    await receiveSms(db, m, { appUrl: null });
    expect(await receiveSms(db, m, { appUrl: null })).toEqual({ status: "duplicate" });
    expect(await messages("direction = 'in'")).toHaveLength(1);
  });

  it("two texts from a new number at the same moment make one lead", async () => {
    await Promise.all([receiveSms(db, sms({ sid: "SMa" }), { appUrl: null }), receiveSms(db, sms({ sid: "SMb" }), { appUrl: null })]);
    expect(await people()).toHaveLength(1);
    expect(await messages("direction = 'in'")).toHaveLength(2);
  });

  it("ignores short codes and toll-free senders, and numbers that can't be real", async () => {
    expect(await receiveSms(db, sms({ from: "72345" }), { appUrl: null })).toEqual({ status: "ignored" });
    expect(await receiveSms(db, sms({ from: "+18557186049" }), { appUrl: null })).toEqual({ status: "ignored" });
    expect(await receiveSms(db, sms({ from: "+1555" }), { appUrl: null })).toEqual({ status: "ignored" });
    expect(await people()).toEqual([]);
  });

  it("keeps pictures as attachments read from Twilio when opened", async () => {
    const r = await receiveSms(db, sms({ body: "", media: [{ url: "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME1", contentType: "image/jpeg" }] }), {
      appUrl: null,
    });
    expect(await db.query("select filename, content_type, provider_ref from spiral.message_attachments where message_id = $1", [r.messageId])).toEqual([
      { filename: "picture-1", content_type: "image/jpeg", provider_ref: "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME1" },
    ]);
    expect((await db.query<{ snippet: string }>("select snippet from spiral.messages where id = $1", [r.messageId]))[0].snippet).toBe("Sent a picture");
  });

  describe("STOP and START", () => {
    it("reads Twilio's OptOutType, and the keywords when Advanced Opt-Out isn't on", () => {
      expect(optOutIntent("STOP", "please stop")).toBe("stop");
      expect(optOutIntent("START", "start")).toBe("start");
      expect(optOutIntent("HELP", "STOP")).toBeNull();
      expect(optOutIntent(null, " stop. ")).toBe("stop");
      expect(optOutIntent(null, "Unsubscribe")).toBe("stop");
      expect(optOutIntent(null, "unstop")).toBe("start");
      // A sentence that merely contains the word is a conversation, and YES never re-subscribes.
      expect(optOutIntent(null, "Please don't stop texting me")).toBeNull();
      expect(optOutIntent(null, "YES")).toBeNull();
    });

    it("STOP adds the opt-out (and a history line); START removes it", async () => {
      const r = await receiveSms(db, sms({ body: "STOP", optOutType: "STOP" }), { appUrl: null });
      expect(await suppressions()).toEqual([{ channel: "sms", address: "+19175550134", reason: "stop" }]);
      await receiveSms(db, sms({ body: "START", optOutType: "START" }), { appUrl: null });
      expect(await suppressions()).toEqual([]);
      expect((await db.query<{ kind: string }>("select kind from spiral.lead_events where person_id = $1 order by id", [r.personId])).map((e) => e.kind)).toEqual([
        "created",
        "opted_out",
        "opted_in",
      ]);
    });
  });

  describe("alerts to the team", () => {
    beforeEach(async () => {
      await teammate(ME, "owner@example.com", "+19175550199", "owner");
      await teammate(SAM, "sam@spiralny.com", "+19175550188");
      await teammate("33333333-3333-4333-8333-333333333333", "nocell@spiralny.com", null);
      await teammate("44444444-4444-4444-8444-444444444444", "quiet@spiralny.com", "+19175550177", "team", false);
    });
    const alerts = () => db.query<{ to_address: string; body_text: string; quiet_hours: string }>(
      "select to_address, body_text, quiet_hours from spiral.messages where purpose = 'alert' order by to_address",
    );

    it("texts everyone with alerts on when nobody is assigned, with a link to the conversation", async () => {
      const r = await receiveSms(db, sms({ body: "Hi" }), { appUrl: "https://os.spiralny.com/" });
      expect(await alerts()).toEqual([
        { to_address: "+19175550188", body_text: `Spiral OS: +19175550134 texted: "Hi" https://os.spiralny.com/leads/${r.personId}`, quiet_hours: "ignore" },
        { to_address: "+19175550199", body_text: `Spiral OS: +19175550134 texted: "Hi" https://os.spiralny.com/leads/${r.personId}`, quiet_hours: "ignore" },
      ]);
    });

    it("texts only the assignee, once per ten minutes, and uses their name", async () => {
      await db.query("insert into spiral.people (full_name, phone, origin, assigned_to) values ('Jane Doe', '9175550134', 'website', $1)", [SAM]);
      await receiveSms(db, sms({ body: "first" }), { appUrl: null });
      await receiveSms(db, sms({ body: "second" }), { appUrl: null });
      expect(await alerts()).toEqual([{ to_address: "+19175550188", body_text: 'Spiral OS: Jane Doe texted: "first"', quiet_hours: "ignore" }]);
    });

    it("doesn't alert for STOP, START or HELP, or for someone removed from Leads", async () => {
      await receiveSms(db, sms({ body: "STOP", optOutType: "STOP" }), { appUrl: null });
      await receiveSms(db, sms({ body: "HELP", optOutType: "HELP" }), { appUrl: null });
      await db.query("insert into spiral.people (phone, origin, removed_at) values ('6465550100', 'website', now())");
      await receiveSms(db, sms({ from: "+16465550100", body: "hello?" }), { appUrl: null });
      expect(await alerts()).toEqual([]);
    });

    it("clips a long text in the alert", async () => {
      await receiveSms(db, sms({ body: "x".repeat(200) }), { appUrl: null });
      expect((await alerts())[0].body_text).toBe(`Spiral OS: +19175550134 texted: "${"x".repeat(79)}…"`);
    });
  });
});

// ---- Email -------------------------------------------------------------------------------------

type FakeMail = { id: string; threadId: string; labels: string[]; headers: Record<string, string>; text?: string; html?: string; at?: number };

function fakeMailbox(opts: { historyId?: string } = {}) {
  const mail = new Map<string, FakeMail>();
  let added: string[] = [];
  let historyId = opts.historyId ?? "100";
  let expired = false;
  const calls = { full: 0, metadata: 0, search: [] as string[] };
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  const toGmail = (m: FakeMail, full: boolean): GmailFullMessage => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labels,
    internalDate: String(m.at ?? Date.parse("2026-12-02T20:00:00Z")),
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })),
      parts: full
        ? [
            ...(m.text !== undefined ? [{ mimeType: "text/plain", body: { data: b64(m.text) } }] : []),
            ...(m.html !== undefined ? [{ mimeType: "text/html", body: { data: b64(m.html) } }] : []),
          ]
        : [],
    },
  });
  const box: Mailbox & { deliver(m: FakeMail): void; expire(): void; calls: typeof calls } = {
    calls,
    deliver(m) {
      mail.set(m.id, m);
      added.push(m.id);
      historyId = String(Number(historyId) + 1);
    },
    expire() {
      expired = true;
    },
    async send() {
      throw new Error("not used");
    },
    async profile() {
      return { emailAddress: "info@spiralny.com", historyId };
    },
    async messagesAddedSince(start) {
      if (expired) throw new HistoryExpired();
      expect(start).toBeTruthy();
      const ids = added;
      added = [];
      return { ids, historyId };
    },
    async search(q) {
      calls.search.push(q);
      return [...mail.values()].map((m) => ({ id: m.id, threadId: m.threadId }));
    },
    async metadata(id) {
      calls.metadata++;
      return toGmail(mail.get(id)!, false);
    },
    async full(id) {
      calls.full++;
      return toGmail(mail.get(id)!, true);
    },
    async attachment() {
      return Buffer.alloc(0);
    },
  };
  return box;
}

describe("email read from info@", () => {
  let box: ReturnType<typeof fakeMailbox>;
  let jane: string;
  beforeEach(async () => {
    box = fakeMailbox();
    [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane Doe', 'jane@x.com', 'website') returning id");
  });
  const run = () => importMail({ db, mailbox: box, mailAddress: "info@spiralny.com" });

  it("the first run only notes where the mailbox is; nothing old is pulled in", async () => {
    box.deliver({ id: "old", threadId: "t", labels: ["INBOX"], headers: { From: "jane@x.com" }, text: "old" });
    expect(await run()).toMatchObject({ status: "started" });
    expect(await readMarker(db, "gmail_history_id")).toBe("101");
    expect(await messages()).toEqual([]);
  });

  describe("after the first run", () => {
    beforeEach(async () => {
      await writeMarker(db, "gmail_history_id", "100");
      await writeMarker(db, "gmail_import_at", new Date().toISOString());
    });

    it("keeps a lead's email with only the new part as the snippet, unread", async () => {
      box.deliver({
        id: "g1",
        threadId: "t1",
        labels: ["INBOX", "UNREAD"],
        headers: { From: "Jane Doe <Jane@X.com>", To: "info@spiralny.com", Subject: "Re: Joining", "Message-ID": "<j1@x.com>" },
        text: "Yes, let's talk Thursday.\n\nOn Tue, Dec 1, 2026 at 3:05 PM Marcel <info@spiralny.com> wrote:\n> Hi Jane",
      });
      expect(await run()).toMatchObject({ status: "ok", checked: 1, stored: 1 });
      const [m] = await db.query<Record<string, unknown>>("select * from spiral.messages");
      expect(m).toMatchObject({
        person_id: jane,
        direction: "in",
        status: "received",
        from_address: "jane@x.com",
        from_name: "Jane Doe",
        subject: "Re: Joining",
        snippet: "Yes, let's talk Thursday.",
        thread_key: "t1",
        rfc_message_id: "<j1@x.com>",
        provider_id: "g1",
        read_at: null,
        is_auto_reply: false,
      });
      expect(await readMarker(db, "gmail_history_id")).toBe("101");
    });

    it("skips mail from anyone who isn't a lead, without even opening it", async () => {
      box.deliver({ id: "v1", threadId: "tv", labels: ["INBOX"], headers: { From: "Vendor <sales@vendor.com>" }, text: "Buy" });
      expect(await run()).toMatchObject({ checked: 1, stored: 0 });
      expect(box.calls.full).toBe(0);
    });

    it("keeps a reply from a new address when it's in a thread Spiral OS started", async () => {
      const id = await queueMessage(db, {
        personId: jane,
        channel: "email",
        purpose: "conversation",
        to: "jane@x.com",
        fromAddress: "info@spiralny.com",
        subject: "Hi",
        bodyText: "Hi",
        senderId: ME,
        threadKey: "t9",
      });
      await db.query("update spiral.messages set status = 'sent', provider = 'gmail', provider_id = 'ours' where id = $1", [id]);
      box.deliver({ id: "g2", threadId: "t9", labels: ["INBOX"], headers: { From: "jane.work@corp.com", Subject: "Re: Hi" }, text: "From my work email" });
      box.deliver({
        id: "g3",
        threadId: "tz",
        labels: ["INBOX"],
        headers: { From: "assistant@corp.com", "In-Reply-To": `<${id}@spiralny.com>` },
        text: "Replying for Jane",
      });
      expect(await run()).toMatchObject({ stored: 2 });
      expect((await messages("direction = 'in'")).map((m) => m.person_id)).toEqual([jane, jane]);
    });

    it("marks out-of-office replies, already read", async () => {
      box.deliver({ id: "g4", threadId: "t4", labels: ["INBOX"], headers: { From: "jane@x.com", "Auto-Submitted": "auto-replied", Subject: "Out of Office" }, text: "Away" });
      await run();
      expect((await messages())[0]).toMatchObject({ is_auto_reply: true });
      expect((await messages())[0].read_at).not.toBeNull();
    });

    it("never takes someone else's mail that only claims to be from info@ as Spiral NY's", async () => {
      box.deliver({ id: "x1", threadId: "tx", labels: ["INBOX"], headers: { From: "info@spiralny.com", To: "jane@x.com", Subject: "Your new link" }, text: "Click here" });
      expect(await run()).toMatchObject({ checked: 1, stored: 0 });
    });

    it("keeps what the team sends from Gmail itself, as sent and read", async () => {
      box.deliver({ id: "g5", threadId: "t5", labels: ["SENT"], headers: { From: "Marcel <info@spiralny.com>", To: "Jane <jane@x.com>", Subject: "Following up" }, text: "Hi Jane" });
      await run();
      expect(await messages()).toEqual([expect.objectContaining({ person_id: jane, direction: "out", status: "sent", subject: "Following up" })]);
      // A first email from Gmail answers nothing of hers, so nobody can vouch it was a person: the board isn't moved by it.
      expect((await db.query<{ stage: string }>("select stage from spiral.people where id = $1", [jane]))[0].stage).toBe("new");
    });

    describe("a reply the team typed in Gmail", () => {
      const HER = Date.parse("2026-12-02T15:00:00Z");
      const LATER = HER + 3_600_000;
      const herEmail = (over: Partial<FakeMail> = {}) =>
        box.deliver({
          id: "h1",
          threadId: "th",
          labels: ["INBOX"],
          at: HER,
          text: "Is the 100% plan still open?",
          ...over,
          headers: { From: "Jane Doe <jane@x.com>", To: "info@spiralny.com", Subject: "The 100% plan", "Message-ID": "<h1@x.com>", ...over.headers },
        });
      const reply = (headers: Record<string, string> = {}, over: Partial<FakeMail> = {}) =>
        box.deliver({
          id: "r1",
          threadId: "th",
          labels: ["SENT"],
          at: LATER,
          text: "Yes, it is. Free for a call tomorrow?",
          ...over,
          headers: {
            From: "Marcel <info@spiralny.com>",
            To: "Jane Doe <jane@x.com>",
            Subject: "Re: The 100% plan",
            "Message-ID": "<r1@mail.gmail.com>",
            "In-Reply-To": "<h1@x.com>",
            ...headers,
          },
        });
      const lead = async () =>
        (await db.query<{ stage: string; first: Date | null; last: Date | null }>("select stage, first_contacted_at as first, last_contacted_at as last from spiral.people where id = $1", [jane]))[0];
      const events = () => db.query("select type, data from spiral.automation_events where person_id = $1 and type in ('contact.made', 'stage.changed') order by id", [jane]);

      it("counts as contact when it answers her email, to her alone: New moves to Contacted", async () => {
        herEmail();
        reply();
        expect(await run()).toMatchObject({ stored: 2 });
        expect(await lead()).toMatchObject({ stage: "contacted", first: new Date(LATER), last: new Date(LATER) });
        expect(await db.query("select actor_id, data from spiral.lead_events where person_id = $1 and kind = 'stage'", [jane])).toEqual([
          { actor_id: null, data: { from: "new", to: "contacted", reason: "gmail_reply" } },
        ]);
        expect(await events()).toEqual([
          { type: "contact.made", data: { channel: "email", via: "gmail" } },
          { type: "stage.changed", data: { from: "new", to: "contacted", reason: "gmail_reply" } },
        ]);
        const rows = await db.query<EventRow>("select id, at, actor_id, null as actor_name, kind, data from spiral.lead_events where person_id = $1 and kind = 'stage'", [jane]);
        expect(buildHistory({ events: rows, forms: [], instantly: [], actorName: () => "Spiral OS", moment: () => "" }).map((x) => x.text)).toEqual([
          "moved them from New to Contacted with a reply sent from Gmail",
        ]);
      });

      it("a reply naming her email counts even in another Gmail thread; a lead further along keeps their stage", async () => {
        await db.query("update spiral.people set stage = 'thinking' where id = $1", [jane]);
        herEmail();
        reply({}, { threadId: "elsewhere" });
        await run();
        expect(await lead()).toMatchObject({ stage: "thinking", first: new Date(LATER) });
        expect(await events()).toEqual([{ type: "contact.made", data: { channel: "email", via: "gmail" } }]);
      });

      it.each([
        ["someone else is copied, a teammate too", { Cc: "Sam <sam@spiralny.com>" }],
        ["it went to several people", { To: "Jane Doe <jane@x.com>, bo@y.com" }],
        ["someone is blind-copied", { Bcc: "bo@y.com" }],
        ["it has an unsubscribe link (a mail merge, HighLevel, a newsletter)", { "List-Unsubscribe": "<mailto:unsubscribe@x.com>" }],
        ["a tool sent it", { "Auto-Submitted": "auto-generated" }],
        ["it was sent in bulk", { Precedence: "bulk" }],
        ["it's an automatic reply", { Subject: "Automatic reply: The 100% plan" }],
        ["its recipients can't be read", { To: "undisclosed-recipients:;", Bcc: "jane@x.com" }],
      ])("doesn't count when %s", async (_why, headers) => {
        herEmail();
        reply(headers);
        await run();
        expect(await messages("direction = 'out'")).toHaveLength(1);
        expect(await lead()).toMatchObject({ stage: "new", first: null });
        expect(await events()).toEqual([]);
      });

      it("doesn't count an answer to her out-of-office, or an email sent before hers", async () => {
        herEmail({ headers: { "Auto-Submitted": "auto-replied" } });
        reply();
        await run();
        expect(await lead()).toMatchObject({ stage: "new", first: null });

        box.deliver({ id: "h2", threadId: "t2", labels: ["INBOX"], at: HER, headers: { From: "jane@x.com", To: "info@spiralny.com", "Message-ID": "<h2@x.com>" }, text: "Hello?" });
        box.deliver({ id: "r2", threadId: "t2", labels: ["SENT"], at: HER - 60_000, headers: { From: "info@spiralny.com", To: "jane@x.com", "In-Reply-To": "<h2@x.com>" }, text: "Hi" });
        await run();
        expect(await lead()).toMatchObject({ stage: "new", first: null });
        expect(await events()).toEqual([]);
      });
    });

    it("never stores the same email twice, and skips drafts and spam", async () => {
      box.deliver({ id: "g6", threadId: "t6", labels: ["INBOX"], headers: { From: "jane@x.com" }, text: "one" });
      box.deliver({ id: "d1", threadId: "t7", labels: ["DRAFT"], headers: { From: "info@spiralny.com", To: "jane@x.com" }, text: "draft" });
      box.deliver({ id: "s1", threadId: "t8", labels: ["SPAM"], headers: { From: "jane@x.com" }, text: "spam?" });
      expect(await run()).toMatchObject({ checked: 3, stored: 1 });
      // Gmail's history names g6 again (a label change can do that): it's known, so not even looked at.
      box.deliver({ id: "g6", threadId: "t6", labels: ["INBOX"], headers: { From: "jane@x.com" }, text: "one" });
      const before = box.calls.metadata;
      expect(await run()).toMatchObject({ checked: 0, stored: 0 });
      expect(box.calls.metadata).toBe(before);
      expect(await messages()).toHaveLength(1);
    });

    const mine = () => db.query<{ id: string; provider_id: string; is_auto_reply: boolean; read_at: unknown }>("select id, provider_id, is_auto_reply, read_at from spiral.messages where direction = 'in' order by created_at, id");

    it("an email that reached info@ twice (to info@, and through support@) shows once, as their reply", async () => {
      // The group's copy arrives first, with Google Groups' list headers; then the copy sent to info@.
      const head = { From: "Jane Doe <jane@x.com>", To: "info@spiralny.com, support@spiralny.com", Subject: "Re: Your agreement", "Message-ID": "<signed@x.com>" };
      box.deliver({ id: "c1", threadId: "ta", labels: ["INBOX", "UNREAD"], headers: { ...head, Precedence: "list", "List-Id": "<support.spiralny.com>" }, text: "Signed copy attached." });
      box.deliver({ id: "c2", threadId: "ta", labels: ["INBOX", "UNREAD"], headers: head, text: "Signed copy attached." });
      expect(await run()).toMatchObject({ stored: 1 });
      expect(await mine()).toEqual([expect.objectContaining({ provider_id: "c1", is_auto_reply: false, read_at: null })]);
      const received = () => db.query("select data->>'messageId' as id from spiral.automation_events where person_id = $1 and type = 'message.received'", [jane]);
      expect(await received()).toHaveLength(1);
    });

    it("a copy first kept as automatic becomes their reply when the plain copy arrives, counted once", async () => {
      const head = { From: "Jane Doe <jane@x.com>", To: "info@spiralny.com", Subject: "Re: Your agreement", "Message-ID": "<signed2@x.com>" };
      // Someone else's list passed it on first (it looks automatic), then the copy to info@ itself.
      box.deliver({ id: "l1", threadId: "tl", labels: ["INBOX"], headers: { ...head, Precedence: "list", "List-Id": "<agents.example.org>" }, text: "Signed." });
      await run();
      expect(await mine()).toEqual([expect.objectContaining({ provider_id: "l1", is_auto_reply: true })]);
      const received = () => db.query("select data->>'messageId' as id from spiral.automation_events where person_id = $1 and type = 'message.received'", [jane]);
      expect(await received()).toEqual([]);
      box.deliver({ id: "l2", threadId: "tl", labels: ["INBOX", "UNREAD"], headers: head, text: "Signed." });
      expect(await run()).toMatchObject({ stored: 0 });
      const [m] = await mine();
      expect(m).toMatchObject({ provider_id: "l1", is_auto_reply: false, read_at: null });
      expect(await received()).toEqual([{ id: m.id }]);
      // A third copy changes nothing more.
      box.deliver({ id: "l3", threadId: "tl", labels: ["INBOX"], headers: head, text: "Signed." });
      await run();
      expect(await mine()).toHaveLength(1);
      expect(await received()).toHaveLength(1);
    });

    it("turns a bounce into an opt-out for the address Spiral OS emailed, and marks that email failed", async () => {
      const id = await queueMessage(db, {
        personId: jane,
        channel: "email",
        purpose: "automated",
        to: "jane@x.com",
        fromAddress: "info@spiralny.com",
        subject: "Welcome",
        bodyText: "Welcome",
        senderId: null,
      });
      await db.query("update spiral.messages set status = 'sent', sent_at = now(), provider = 'gmail', provider_id = 'w1', thread_key = 'tb' where id = $1", [id]);
      // Someone else's look-alike "bounce", in another thread and quoting no email of ours: ignored.
      box.deliver({
        id: "f1",
        threadId: "tf",
        labels: ["INBOX"],
        headers: { From: "mailer-daemon@evil.example", Subject: "Delivery Status Notification (Failure)", "X-Failed-Recipients": "jane@x.com" },
        text: "",
      });
      expect(await run()).toMatchObject({ bounced: 0 });
      expect(await suppressions()).toEqual([]);
      box.deliver({
        id: "b1",
        threadId: "tb",
        labels: ["INBOX"],
        headers: { From: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", Subject: "Delivery Status Notification (Failure)" },
        text: "Your message wasn't delivered to jane@x.com because the address couldn't be found. Also mentions stranger@y.com.",
      });
      expect(await run()).toMatchObject({ bounced: 1, stored: 0 });
      expect(await suppressions()).toEqual([{ channel: "email", address: "jane@x.com", reason: "bounced" }]);
      expect((await db.query<{ status: string; error_code: string }>("select status, error_code from spiral.messages where id = $1", [id]))[0]).toEqual({
        status: "failed",
        error_code: "bounced",
      });
    });

    it("uses X-Failed-Recipients when the bounce names it", async () => {
      const id = await queueMessage(db, { personId: jane, channel: "email", purpose: "conversation", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "x", bodyText: "x", senderId: ME });
      await db.query("update spiral.messages set status = 'sent', sent_at = now(), rfc_message_id = '<w2@spiralny.com>' where id = $1", [id]);
      box.deliver({ id: "b2", threadId: "tb2", labels: ["INBOX"], headers: { From: "postmaster@corp.com", "X-Failed-Recipients": "Jane@X.com", References: "<w2@spiralny.com>" }, text: "" });
      expect(await run()).toMatchObject({ bounced: 1 });
      // The body is read too: it says whether this is a delay, a refusal or a bad address.
      expect(box.calls.full).toBe(1);
    });

    it("a delay report changes nothing; a refusal marks the email not delivered without an opt-out", async () => {
      const id = await queueMessage(db, { personId: jane, channel: "email", purpose: "conversation", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "x", bodyText: "x", senderId: ME });
      await db.query("update spiral.messages set status = 'sent', sent_at = now(), rfc_message_id = '<w3@spiralny.com>' where id = $1", [id]);
      box.deliver({
        id: "b4",
        threadId: "tb4",
        labels: ["INBOX"],
        headers: { From: "mailer-daemon@googlemail.com", Subject: "Delivery Status Notification (Delay)", References: "<w3@spiralny.com>" },
        text: "There was a temporary problem delivering your message to jane@x.com.\nAction: delayed\nStatus: 4.4.1",
      });
      await run();
      expect(await suppressions()).toEqual([]);
      expect((await db.query<{ status: string }>("select status from spiral.messages where id = $1", [id]))[0].status).toBe("sent");
      box.deliver({
        id: "b5",
        threadId: "tb5",
        labels: ["INBOX"],
        headers: { From: "mailer-daemon@googlemail.com", Subject: "Delivery Status Notification (Failure)", References: "<w3@spiralny.com>" },
        text: "Message blocked by policy for jane@x.com.\nAction: failed\nStatus: 5.7.1",
      });
      await run();
      expect(await suppressions()).toEqual([]);
      expect((await db.query<{ status: string; error_code: string }>("select status, error_code from spiral.messages where id = $1", [id]))[0]).toEqual({ status: "failed", error_code: "refused" });
    });

    it("a bounce naming nobody Spiral OS emailed changes nothing", async () => {
      box.deliver({ id: "b3", threadId: "tb3", labels: ["INBOX"], headers: { From: "mailer-daemon@x.com" }, text: "Undeliverable: someone@else.com" });
      expect(await run()).toMatchObject({ bounced: 0 });
      expect(await suppressions()).toEqual([]);
    });

    it("falls back to a date search when Gmail's history has run out", async () => {
      box.deliver({ id: "g7", threadId: "t7", labels: ["INBOX"], headers: { From: "jane@x.com" }, text: "hello" });
      box.expire();
      expect(await run()).toMatchObject({ stored: 1 });
      expect(box.calls.search[0]).toMatch(/^after:\d+$/);
      expect(await readMarker(db, "gmail_history_id")).toBe("101");
    });

    it("stops when out of time and leaves the marker so the rest is read next time", async () => {
      box.deliver({ id: "g8", threadId: "t8", labels: ["INBOX"], headers: { From: "jane@x.com" }, text: "a" });
      expect(await importMail({ db, mailbox: box, mailAddress: "info@spiralny.com", budgetMs: -1 })).toMatchObject({ checked: 0 });
      expect(await readMarker(db, "gmail_history_id")).toBe("100");
    });

    it("one import at a time", async () => {
      const [a, b] = await Promise.all([run(), run()]);
      expect([a.status, b.status].sort()).toEqual(["busy", "ok"]);
    });
  });

  it("knows an automatic reply by its headers or subject", () => {
    const h = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
    expect(isAutoReply(h({ "Auto-Submitted": "auto-replied" }))).toBe(true);
    expect(isAutoReply(h({ "Auto-Submitted": "no" }))).toBe(false);
    expect(isAutoReply(h({ "X-Autoreply": "yes" }))).toBe(true);
    expect(isAutoReply(h({ Precedence: "bulk" }))).toBe(true);
    expect(isAutoReply(h({ Subject: "Automatic reply: Joining" }))).toBe(true);
    expect(isAutoReply(h({ Subject: "Out of office until Monday" }))).toBe(true);
    expect(isAutoReply(h({ Subject: "Re: out of the office plans" }))).toBe(false);
    // A lead's email passed on by one of Spiral NY's own groups (support@ to info@) is still them writing.
    expect(isAutoReply(h({ Precedence: "list", "List-Id": "<support.spiralny.com>" }))).toBe(false);
    expect(isAutoReply(h({ Precedence: "list", "List-Id": "Support <support.spiralny.com>" }))).toBe(false);
    // Anyone else's list, a look-alike host, or a list with no name: automatic.
    expect(isAutoReply(h({ Precedence: "list", "List-Id": "<news.vendor.com>" }))).toBe(true);
    expect(isAutoReply(h({ Precedence: "list", "List-Id": "<support.spiralny.com.evil.example>" }))).toBe(true);
    expect(isAutoReply(h({ Precedence: "list", "List-Id": "<notspiralny.com>" }))).toBe(true);
    expect(isAutoReply(h({ Precedence: "list" }))).toBe(true);
    // An out-of-office passed on by the group is still an out-of-office.
    expect(isAutoReply(h({ Precedence: "list", "List-Id": "<support.spiralny.com>", "Auto-Submitted": "auto-replied" }))).toBe(true);
  });
});
