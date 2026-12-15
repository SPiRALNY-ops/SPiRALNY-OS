/**
 * The send pipeline on embedded Postgres with fake providers: every path a message can take, and
 * above all that nothing is ever sent twice, whatever fails and wherever the server stops.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { applySmsStatus, dispatch, MAX_ATTEMPTS, queueMessage, reconcile, suppress, type DispatchDeps, type QueueInput } from "./outbox";
import { SendFailure, type EmailProvider, type OutgoingEmail, type OutgoingSms, type SmsProvider } from "./providers";
import { DEFAULT_SETTINGS, writeSettings, type MessagingSettings } from "./settings";

const ME = "11111111-1111-4111-8111-111111111111";
const LIVE = { email: "live", sms: "live" } as const;
const NY = "America/New_York";
const AFTERNOON = new Date("2026-12-02T20:00:00Z");

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await setSettings({ modes: LIVE });
});
afterEach(async () => {
  await db.close();
});

async function setSettings(over: Partial<MessagingSettings>) {
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, ...over });
}

async function person(fields: Record<string, unknown> = {}): Promise<string> {
  const f: Record<string, unknown> = { full_name: "Jane Doe", email: "jane@x.com", phone: "9175550134", origin: "website", ...fields };
  const [row] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, removed_at) values ($1, $2, $3, $4, $5) returning id",
    [f.full_name, f.email, f.phone, f.origin, f.removed_at ?? null],
  );
  return row.id;
}

/** A fake Gmail: remembers what it "sent", and can be told to fail once. */
function fakeEmail() {
  const sent: OutgoingEmail[] = [];
  let failNext: (() => never) | null = null;
  let n = 0;
  const provider: EmailProvider & { sent: OutgoingEmail[]; fail(f: () => never): void } = {
    address: "info@spiralny.com",
    sent,
    fail(f) {
      failNext = f;
    },
    async send(m) {
      if (failNext) {
        const f = failNext;
        failNext = null;
        f();
      }
      sent.push(m);
      n++;
      return { providerId: `gm${n}`, threadKey: m.threadKey ?? `th${n}` };
    },
    async findSent(rfc) {
      const i = sent.findIndex((m) => m.rfcMessageId === rfc);
      return i < 0 ? null : { providerId: `gm-found-${i}`, threadKey: `th-found-${i}` };
    },
  };
  return provider;
}

function fakeSms() {
  const sent: (OutgoingSms & { at: Date })[] = [];
  let failNext: (() => never) | null = null;
  let n = 0;
  const provider: SmsProvider & { sent: typeof sent; fail(f: () => never): void } = {
    sent,
    fail(f) {
      failNext = f;
    },
    async send(m) {
      if (failNext) {
        const f = failNext;
        failNext = null;
        f();
      }
      sent.push({ ...m, at: new Date() });
      n++;
      return { providerId: `SM${n}`, providerStatus: "queued" };
    },
    async findSent({ to, body }) {
      const hit = sent.find((s) => s.to === to && s.body === body);
      return hit ? { providerId: "SM-found", providerStatus: "sent" } : null;
    },
  };
  return provider;
}

let email: ReturnType<typeof fakeEmail>;
let sms: ReturnType<typeof fakeSms>;
let now: Date;
beforeEach(() => {
  email = fakeEmail();
  sms = fakeSms();
  now = AFTERNOON;
});

const deps = (over: Partial<DispatchDeps> = {}): DispatchDeps => ({
  db,
  providers: { email, sms },
  ceiling: LIVE,
  timeZone: NY,
  now: () => now,
  appUrl: "https://os.spiralny.com",
  encryptionKey: Buffer.alloc(32, 1),
  ...over,
});

const emailTo = (personId: string | null, over: Partial<QueueInput> = {}): QueueInput => ({
  personId,
  channel: "email",
  purpose: "conversation",
  to: "jane@x.com",
  fromAddress: "info@spiralny.com",
  fromName: "Marcel from Spiral NY",
  subject: "Hello",
  bodyText: "Hi Jane",
  bodyHtml: "<p>Hi Jane</p>",
  senderId: ME,
  sendAfter: new Date(AFTERNOON.getTime() - 1000),
  ...over,
});
const textTo = (personId: string | null, over: Partial<QueueInput> = {}): QueueInput => ({
  personId,
  channel: "sms",
  purpose: "conversation",
  to: "+19175550134",
  bodyText: "Hi Jane, it's Marcel",
  senderId: ME,
  sendAfter: new Date(AFTERNOON.getTime() - 1000),
  ...over,
});

const msg = async (id: string) =>
  (
    await db.query<Record<string, unknown>>(
      "select status, provider, provider_id, thread_key, error, error_code, attempts, send_after, provider_status, rfc_message_id, sent_at, delivered_at from spiral.messages where id = $1",
      [id],
    )
  )[0];
const lead = async (id: string) =>
  (await db.query<{ stage: string; first_contacted_at: Date | null; last_contacted_at: Date | null }>(
    "select stage, first_contacted_at, last_contacted_at from spiral.people where id = $1",
    [id],
  ))[0];
const events = async (id: string) =>
  db.query<{ kind: string; actor_id: string | null; data: Record<string, unknown> }>(
    "select kind, actor_id, data from spiral.lead_events where person_id = $1 order by id",
    [id],
  );

describe("sending", () => {
  it("sends a person's email once, threads it, and counts it as the first contact", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    expect((await msg(id)).rfc_message_id).toBe(`<${id}@spiralny.com>`);

    const summary = await dispatch(deps(), { onlyId: id });
    expect(summary).toMatchObject({ sent: 1, failed: 0, unknown: 0 });
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]).toMatchObject({
      rfcMessageId: `<${id}@spiralny.com>`,
      from: { name: "Marcel from Spiral NY", address: "info@spiralny.com" },
      to: { name: "Jane Doe", address: "jane@x.com" },
      subject: "Hello",
      listUnsubscribe: null, // a person's own email doesn't carry one
    });
    expect(await msg(id)).toMatchObject({ status: "sent", provider: "gmail", provider_id: "gm1", thread_key: "th1", attempts: 1 });

    const l = await lead(p);
    expect(l.stage).toBe("contacted");
    expect(l.first_contacted_at).not.toBeNull();
    expect(await events(p)).toEqual([{ kind: "stage", actor_id: ME, data: { from: "new", to: "contacted", reason: "message" } }]);

    // Sending again finds nothing to send.
    expect(await dispatch(deps())).toMatchObject({ sent: 0 });
    expect(email.sent).toHaveLength(1);
  });

  it("doesn't count automated messages as contact, and gives them an unsubscribe link", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p, { purpose: "automated", senderId: null }));
    await dispatch(deps());
    expect(email.sent[0].listUnsubscribe?.url).toMatch(/^https:\/\/os\.spiralny\.com\/api\/unsubscribe\/[A-Za-z0-9_-]{43}$/);
    expect(await msg(id)).toMatchObject({ status: "sent" });
    expect(await lead(p)).toMatchObject({ stage: "new", first_contacted_at: null });
  });

  it("only moves New along; later stages stay where they are, but the last contact updates", async () => {
    const p = await person();
    await db.query("update spiral.people set stage = 'thinking' where id = $1", [p]);
    await queueMessage(db, textTo(p));
    await dispatch(deps());
    expect(await lead(p)).toMatchObject({ stage: "thinking" });
    expect((await lead(p)).last_contacted_at).not.toBeNull();
    expect(await events(p)).toEqual([]);
  });

  it("sends texts and keeps the provider's id", async () => {
    const p = await person();
    const id = await queueMessage(db, textTo(p));
    await dispatch(deps());
    expect(sms.sent).toEqual([expect.objectContaining({ id, to: "+19175550134", body: "Hi Jane, it's Marcel" })]);
    expect(await msg(id)).toMatchObject({ status: "sent", provider: "twilio", provider_id: "SM1", provider_status: "queued" });
  });

  it("passes stored attachments to Gmail", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    await db.query(
      "insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path) values ($1, 'guide.pdf', 'application/pdf', 3, 'a/b')",
      [id],
    );
    await dispatch(deps({ readFile: async (path) => Buffer.from(path) }));
    expect(email.sent[0].attachments).toEqual([{ filename: "guide.pdf", contentType: "application/pdf", content: Buffer.from("a/b") }]);
  });

  it("never sends an email without a file it carries: a missing file fails it, a storage hiccup tries again", async () => {
    const p = await person();
    const gone = await queueMessage(db, emailTo(p, { subject: "Gone" }));
    const later = await queueMessage(db, emailTo(p, { subject: "Later" }));
    for (const [id, path] of [
      [gone, "files/gone"],
      [later, "files/later"],
    ])
      await db.query(
        "insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path) values ($1, 'Agreement.pdf', 'application/pdf', 3, $2)",
        [id, path],
      );
    await dispatch(
      deps({
        readFile: async (path) => {
          if (path === "files/gone") return null;
          throw new Error("storage timed out");
        },
      }),
    );
    expect(email.sent).toEqual([]);
    expect(await msg(gone)).toMatchObject({ status: "failed", error_code: "file_missing", error: "The file “Agreement.pdf” it carries is missing, so it wasn't sent." });
    expect(await msg(later)).toMatchObject({ status: "queued", error: "The file “Agreement.pdf” couldn't be read just now." });
  });

  it("waits for a scheduled time", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p, { sendAfter: new Date(AFTERNOON.getTime() + 3_600_000) }));
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "queued" });
    now = new Date(AFTERNOON.getTime() + 3_600_001);
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "sent" });
  });
});

describe("the gate inside the pipeline", () => {
  it("holds everything while sending is off (the default) and never calls a provider", async () => {
    await setSettings({});
    const p = await person();
    const a = await queueMessage(db, emailTo(p));
    const b = await queueMessage(db, textTo(p));
    expect(await dispatch(deps())).toMatchObject({ held: 2, sent: 0 });
    expect(await msg(a)).toMatchObject({ status: "held", error: "Sending email is switched off, so nothing was sent." });
    expect(await msg(b)).toMatchObject({ status: "held" });
    expect(email.sent).toEqual([]);
    expect(sms.sent).toEqual([]);
  });

  it("can't go further than the server allows, whatever Settings says", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    await dispatch(deps({ ceiling: { email: "outbox", sms: "live" } }));
    expect(await msg(id)).toMatchObject({ status: "held" });
  });

  it("in test mode, only the team's own addresses and the test list get messages", async () => {
    await setSettings({ modes: { email: "allowlist", sms: "allowlist" }, testAddresses: ["(646) 555-0100"] });
    await db.query("insert into spiral.profiles (user_id, email, role, cell_phone) values ($1, 'owner@example.com', 'owner', '+19175550199')", [ME]);
    const p = await person();
    const toLead = await queueMessage(db, emailTo(p));
    const toTeam = await queueMessage(db, emailTo(null, { to: "owner@example.com", purpose: "test" }));
    const toCell = await queueMessage(db, textTo(null, { to: "+19175550199", purpose: "alert" }));
    const toTest = await queueMessage(db, textTo(null, { to: "+16465550100", purpose: "test" }));
    const toEnv = await queueMessage(db, emailTo(null, { to: "qa@opslabs.dev", purpose: "test" }));
    await dispatch(deps({ envAllowlist: "qa@opslabs.dev, other@x.com" }));
    expect(await msg(toLead)).toMatchObject({ status: "held" });
    expect(await msg(toTeam)).toMatchObject({ status: "sent" });
    expect(await msg(toCell)).toMatchObject({ status: "sent" });
    expect(await msg(toTest)).toMatchObject({ status: "sent" });
    expect(await msg(toEnv)).toMatchObject({ status: "sent" });
  });

  it("pausing keeps everything waiting, untouched, until it's resumed", async () => {
    await setSettings({ modes: LIVE, paused: true });
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    expect(await dispatch(deps())).toMatchObject({ sent: 0, held: 0 });
    expect(await msg(id)).toMatchObject({ status: "queued" });
    await setSettings({ modes: LIVE, paused: false });
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "sent" });
  });

  it("cancels for an opt-out on that channel only", async () => {
    const p = await person();
    await suppress(db, { channel: "sms", address: "+19175550134", reason: "stop", personId: p });
    const t = await queueMessage(db, textTo(p));
    const e = await queueMessage(db, emailTo(p));
    await dispatch(deps());
    expect(await msg(t)).toMatchObject({ status: "canceled", error_code: "opted_out", error: "They opted out of texts (replied STOP)." });
    expect(await msg(e)).toMatchObject({ status: "sent" });
    expect(sms.sent).toEqual([]);
    expect((await events(p)).map((x) => x.kind)).toContain("opted_out");
  });

  it("sends nothing to someone removed from Leads", async () => {
    const p = await person({ removed_at: new Date() });
    const id = await queueMessage(db, emailTo(p));
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "canceled", error_code: "removed" });
  });

  it("moves a text written at night to 9 AM their time, then sends it", async () => {
    now = new Date("2026-12-03T02:30:00Z"); // 9:30 PM
    const p = await person();
    const id = await queueMessage(db, textTo(p, { sendAfter: now }));
    expect(await dispatch(deps())).toMatchObject({ deferred: 1, sent: 0 });
    expect(await msg(id)).toMatchObject({ status: "queued", error: "Waiting for quiet hours to end." });
    expect(new Date((await msg(id)).send_after as string).toISOString()).toBe("2026-12-03T14:00:00.000Z");
    now = new Date("2026-12-03T14:00:01Z");
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "sent", error: null });
  });

  it("drops an automated reminder that's past its time instead of sending it late", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p, { purpose: "automated", senderId: null, maxLateAt: new Date(AFTERNOON.getTime() - 60_000) }));
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "canceled", error_code: "too_late" });
    expect(email.sent).toEqual([]);
  });

  it("stops at the mailbox's daily cap and continues as the 24 hours roll on", async () => {
    await setSettings({ modes: LIVE, emailDailyCap: 2 });
    const p = await person();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await queueMessage(db, emailTo(p, { subject: `S${i}`, sendAfter: new Date(AFTERNOON.getTime() - 1000 + i) })));
    await dispatch(deps());
    expect(await Promise.all(ids.map(async (id) => (await msg(id)).status))).toEqual(["sent", "sent", "queued"]);
    // A day later the first two have rolled out of the window.
    now = new Date(AFTERNOON.getTime() + 25 * 3_600_000);
    await db.query("update spiral.messages set claimed_at = claimed_at - interval '25 hours' where status = 'sent'");
    await dispatch(deps());
    expect((await msg(ids[2])).status).toBe("sent");
  });
});

describe("failures, crashes and never sending twice", () => {
  it("a refusal fails the message and it's never tried again", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    email.fail(() => {
      throw new SendFailure("Gmail rejected it (HTTP 400): Invalid To header", "rejected", "400");
    });
    expect(await dispatch(deps())).toMatchObject({ failed: 1 });
    expect(await msg(id)).toMatchObject({ status: "failed", error_code: "400", error: "Gmail rejected it (HTTP 400): Invalid To header" });
    await dispatch(deps());
    expect(email.sent).toEqual([]);
    expect(await lead(p)).toMatchObject({ stage: "new", first_contacted_at: null });
  });

  it("Twilio's 'they replied STOP' (21610) fails the text and records the opt-out", async () => {
    const p = await person();
    const id = await queueMessage(db, textTo(p));
    sms.fail(() => {
      throw new SendFailure("They replied STOP, so Twilio won't text them.", "rejected", "21610");
    });
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "failed", error_code: "21610" });
    expect(await db.query("select channel, address, reason from spiral.suppressions")).toEqual([
      { channel: "sms", address: "+19175550134", reason: "stop" },
    ]);
  });

  it("tries again later when nothing was sent, then gives up after the last try", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      email.fail(() => {
        throw new SendFailure("Google is limiting how fast info@ can send.", "retry", "429");
      });
      await dispatch(deps());
      const m = await msg(id);
      expect(m.attempts).toBe(attempt);
      if (attempt < MAX_ATTEMPTS) {
        expect(m.status).toBe("queued");
        // Not due again until its wait is over (1, 5, 15, 30 minutes).
        now = new Date(new Date(m.send_after as string).getTime() + 1);
      } else {
        expect(m.status).toBe("failed");
      }
    }
    expect(email.sent).toEqual([]);
  });

  it("a timeout is never sent again on its own; the reconciler confirms it went", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    // Gmail took the message, but the answer never came back.
    email.fail(() => {
      throw new SendFailure("Gmail didn't answer in time.", "ambiguous");
    });
    const realSend = email.send;
    email.send = async (m) => {
      try {
        return await realSend(m);
      } catch {
        email.sent.push(m);
        throw new SendFailure("Gmail didn't answer in time.", "ambiguous");
      }
    };
    expect(await dispatch(deps())).toMatchObject({ unknown: 1 });
    expect(await msg(id)).toMatchObject({ status: "unknown" });
    await dispatch(deps());
    expect(email.sent).toHaveLength(1); // not again

    expect(await reconcile(deps())).toEqual({ confirmed: 1, unknown: 0 });
    expect(await msg(id)).toMatchObject({ status: "sent", provider_id: "gm-found-0", error: null });
    expect(await lead(p)).toMatchObject({ stage: "contacted" }); // counts once confirmed
  });

  it("a timeout that really didn't go stays 'unknown' for a person to decide", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    email.fail(() => {
      throw new SendFailure("Gmail didn't answer in time.", "ambiguous");
    });
    await dispatch(deps());
    expect(await reconcile(deps())).toEqual({ confirmed: 0, unknown: 0 });
    expect(await msg(id)).toMatchObject({ status: "unknown" });
    expect(email.sent).toEqual([]);
  });

  it("a server that stopped mid-send: confirmed when the provider has it, 'unknown' when it doesn't, never re-sent", async () => {
    const p = await person();
    const went = await queueMessage(db, emailTo(p, { subject: "went" }));
    const lost = await queueMessage(db, textTo(p, { bodyText: "lost" }));
    // Both were claimed ("sending" committed), then the server died before recording anything.
    await db.query("update spiral.messages set status = 'sending', claimed_at = $1::timestamptz - interval '5 minutes', attempts = 1", [
      AFTERNOON.toISOString(),
    ]);
    email.sent.push({ rfcMessageId: `<${went}@spiralny.com>` } as OutgoingEmail);

    // A message still being sent (claimed a moment ago) is left alone.
    const fresh = await queueMessage(db, emailTo(p, { subject: "fresh" }));
    await db.query("update spiral.messages set status = 'sending', claimed_at = $2 where id = $1", [fresh, AFTERNOON.toISOString()]);

    expect(await reconcile(deps())).toEqual({ confirmed: 1, unknown: 1 });
    expect(await msg(went)).toMatchObject({ status: "sent" });
    expect(await msg(lost)).toMatchObject({ status: "unknown", error: "Spiral OS stopped while sending this and couldn't confirm it went out." });
    expect(await msg(fresh)).toMatchObject({ status: "sending" });
    await dispatch(deps());
    expect(sms.sent).toEqual([]);
  });

  it("a provider that can't be asked right now is asked again next time", async () => {
    const p = await person();
    const id = await queueMessage(db, emailTo(p));
    await db.query("update spiral.messages set status = 'sending', claimed_at = $1::timestamptz - interval '5 minutes'", [AFTERNOON.toISOString()]);
    email.findSent = async () => {
      throw new Error("Gmail is down");
    };
    expect(await reconcile(deps())).toEqual({ confirmed: 0, unknown: 0 });
    expect(await msg(id)).toMatchObject({ status: "sending" });
  });

  it("an error the providers don't classify counts as 'may have gone'", async () => {
    const p = await person();
    const id = await queueMessage(db, textTo(p));
    sms.fail(() => {
      throw new TypeError("socket hang up");
    });
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "unknown", error: "socket hang up" });
  });

  it("without a connection, it waits and says why", async () => {
    const p = await person();
    const id = await queueMessage(db, textTo(p));
    await dispatch(deps({ providers: { email, sms: null } }));
    expect(await msg(id)).toMatchObject({ status: "queued", error: "Texting isn't connected yet (see Settings).", attempts: 0 });
    expect(new Date((await msg(id)).send_after as string).getTime()).toBe(AFTERNOON.getTime() + 5 * 60_000);
  });
});

describe("Twilio delivery reports", () => {
  let n = 0;
  async function sentText() {
    const p = await person({ email: `lead${++n}@x.com` });
    const id = await queueMessage(db, textTo(p));
    await dispatch(deps());
    return { p, id };
  }

  it("move the status forward only, whatever order they arrive in", async () => {
    const { id } = await sentText();
    await applySmsStatus(db, { messageId: id, sid: "SM1", status: "delivered", errorCode: null, errorLabel: null });
    expect(await msg(id)).toMatchObject({ status: "delivered", provider_status: "delivered" });
    expect((await msg(id)).delivered_at).not.toBeNull();
    await applySmsStatus(db, { messageId: id, sid: "SM1", status: "sent", errorCode: null, errorLabel: null });
    expect(await msg(id)).toMatchObject({ status: "delivered" });
  });

  it("record carrier failures in plain words, and an opt-out for 21610", async () => {
    const { id } = await sentText();
    await applySmsStatus(db, { messageId: id, sid: "SM1", status: "undelivered", errorCode: "30006", errorLabel: "That number can't get texts." });
    expect(await msg(id)).toMatchObject({ status: "failed", error_code: "30006", error: "That number can't get texts." });

    const second = await sentText();
    await db.query("delete from spiral.suppressions");
    await applySmsStatus(db, { messageId: second.id, sid: "SM2", status: "failed", errorCode: "21610", errorLabel: null });
    expect(await db.query("select address, reason from spiral.suppressions")).toEqual([{ address: "+19175550134", reason: "stop" }]);
  });

  it("ignore reports for another message id or a different SID", async () => {
    const { id } = await sentText();
    await applySmsStatus(db, { messageId: id, sid: "SM-other", status: "delivered", errorCode: null, errorLabel: null });
    await applySmsStatus(db, { messageId: "00000000-0000-4000-8000-000000000000", sid: "SM1", status: "delivered", errorCode: null, errorLabel: null });
    expect(await msg(id)).toMatchObject({ status: "sent" });
  });

  it("a report that beats our own record is applied when the record lands", async () => {
    const p = await person();
    const id = await queueMessage(db, textTo(p));
    sms.send = async (m) => {
      // Twilio reports "delivered" while our send call is still returning.
      await applySmsStatus(db, { messageId: m.id, sid: "SM9", status: "delivered", errorCode: null, errorLabel: null });
      return { providerId: "SM9", providerStatus: "queued" };
    };
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "delivered", provider_id: "SM9", provider_status: "delivered" });
    expect(await lead(p)).toMatchObject({ stage: "contacted" });
  });

  it("a report for an unconfirmed text proves it went", async () => {
    const p = await person();
    const id = await queueMessage(db, textTo(p));
    sms.fail(() => {
      throw new SendFailure("Twilio didn't answer in time.", "ambiguous");
    });
    await dispatch(deps());
    expect(await msg(id)).toMatchObject({ status: "unknown" });
    await applySmsStatus(db, { messageId: id, sid: "SM5", status: "sent", errorCode: null, errorLabel: null });
    expect(await msg(id)).toMatchObject({ status: "sent", provider_id: "SM5" });
    expect(await lead(p)).toMatchObject({ stage: "contacted" });
  });
});
