/**
 * The mail import and the send confirmation must never stall each other: a message Gmail has since
 * deleted (a replaced draft) is skipped, one that keeps failing is skipped after 3 runs, an email
 * Spiral OS sent itself is settled (never stored twice), and a To list with a comma in a quoted
 * name is read right.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { HttpError } from "@/lib/sources/http";
import type { GmailFullMessage, Mailbox } from "@/lib/sources/gmail-workspace";
import { firstAddress } from "@/lib/sources/mime";
import { readMarker, writeMarker } from "@/lib/sync/lease";
import { importMail } from "./inbound";
import { dispatch, queueMessage, reconcile, type DispatchDeps } from "./outbox";
import { SendFailure, type EmailProvider } from "./providers";
import { DEFAULT_SETTINGS, writeSettings } from "./settings";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await writeSettings(db, null, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" } });
});
afterEach(async () => db.close());

type FakeMail = { id: string; threadId: string; labels: string[]; headers: Record<string, string>; text?: string };
function box() {
  const mail = new Map<string, FakeMail>();
  let added: string[] = [];
  let historyId = "100";
  const broken = new Map<string, number>();
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  const g = (m: FakeMail, full: boolean): GmailFullMessage => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labels,
    internalDate: String(Date.now()),
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })),
      parts: full && m.text !== undefined ? [{ mimeType: "text/plain", body: { data: b64(m.text) } }] : [],
    },
  });
  const b = {
    deliver(m: FakeMail) {
      mail.set(m.id, m);
      added.push(m.id);
      historyId = String(Number(historyId) + 1);
    },
    /** Added to history, then deleted (Gmail replaces a draft on every autosave). */
    deliverThenDelete(id: string) {
      added.push(id);
      historyId = String(Number(historyId) + 1);
    },
    /** Answers with a server error every time it's read. */
    breakMessage(id: string) {
      broken.set(id, 0);
      added.push(id);
      historyId = String(Number(historyId) + 1);
    },
    async send(): Promise<never> {
      throw new Error("unused");
    },
    async profile() {
      return { emailAddress: "info@spiralny.com", historyId };
    },
    // Like Gmail: the same history again from the same starting point, until the marker moves.
    async messagesAddedSince() {
      return { ids: [...added], historyId };
    },
    clear() {
      added = [];
    },
    async search() {
      return [];
    },
    async metadata(id: string) {
      if (broken.has(id)) {
        broken.set(id, broken.get(id)! + 1);
        throw new HttpError("Gmail", 500, "backend error");
      }
      const m = mail.get(id);
      if (!m) throw new HttpError("Gmail", 404, "Requested entity was not found.");
      return g(m, false);
    },
    async full(id: string) {
      const m = mail.get(id);
      if (!m) throw new HttpError("Gmail", 404, "not found");
      return g(m, true);
    },
    async attachment() {
      return Buffer.alloc(0);
    },
    tries: (id: string) => broken.get(id) ?? 0,
  };
  return b as unknown as Mailbox & typeof b;
}

const person = async (email = "jane@x.com") => (await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', $1, 'website') returning id", [email]))[0].id;
const deps = (email: EmailProvider): DispatchDeps => ({ db, providers: { email, sms: null }, ceiling: { email: "live", sms: "live" }, timeZone: "America/New_York", appUrl: null, encryptionKey: null, now: () => new Date() });

describe("the mail import never stalls", () => {
  it("skips a message Gmail has since deleted, and still reads the lead's reply", async () => {
    await person();
    await writeMarker(db, "gmail_history_id", "100");
    const mb = box();
    mb.deliverThenDelete("draft-v1");
    mb.deliver({ id: "reply1", threadId: "t", labels: ["INBOX"], headers: { From: "Jane <jane@x.com>", To: "info@spiralny.com", Subject: "Re: hi" }, text: "Yes please" });
    await importMail({ db, mailbox: mb, mailAddress: "info@spiralny.com" });
    expect(await db.query("select body_text from spiral.messages where direction = 'in'")).toEqual([{ body_text: "Yes please" }]);
    expect(await readMarker(db, "gmail_history_id")).not.toBe("100");
  });

  it("tries a message that keeps failing on 3 runs, then skips it and carries on", async () => {
    await person();
    await writeMarker(db, "gmail_history_id", "100");
    const mb = box();
    mb.breakMessage("bad1");
    mb.deliver({ id: "reply1", threadId: "t", labels: ["INBOX"], headers: { From: "Jane <jane@x.com>", To: "info@spiralny.com", Subject: "Re: hi" }, text: "Yes please" });
    const run = () => importMail({ db, mailbox: mb, mailAddress: "info@spiralny.com" });
    await expect(run()).rejects.toThrow(/500/);
    await expect(run()).rejects.toThrow(/500/);
    await run();
    expect(mb.tries("bad1")).toBe(3);
    expect(await db.query("select count(*)::int as n from spiral.messages where direction = 'in'")).toEqual([{ n: 1 }]);
    expect(await readMarker(db, "gmail_import_failures")).toBe("{}");
  });
});

describe("an email Spiral OS sent is never shown twice", () => {
  it("one whose send wasn't confirmed is settled by the import, and reconcile has nothing left to do", async () => {
    const pid = await person();
    let foundYet = false;
    const email: EmailProvider = {
      address: "info@spiralny.com",
      async send() {
        throw new SendFailure("Gmail didn't answer in time", "ambiguous");
      },
      async findSent() {
        return foundYet ? { providerId: "g-sent-1", threadKey: "t-sent" } : null;
      },
    };
    const me = "11111111-1111-4111-8111-111111111111";
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'mia@spiralny.com', 'Mia', 'team')", [me]);
    const id = await db.transaction((tx) => queueMessage(tx, { personId: pid, channel: "email", purpose: "conversation", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "Hello", bodyText: "Hi Jane", senderId: me }));
    await dispatch(deps(email), { onlyId: id });
    const [m] = await db.query<{ status: string; rfc_message_id: string }>("select status, rfc_message_id from spiral.messages where id = $1", [id]);
    expect(m.status).toBe("unknown");
    await reconcile(deps(email));
    await writeMarker(db, "gmail_history_id", "100");
    const mb = box();
    mb.deliver({ id: "g-sent-1", threadId: "t-sent", labels: ["SENT"], headers: { From: "info@spiralny.com", To: "jane@x.com", Subject: "Hello", "Message-ID": m.rfc_message_id }, text: "Hi Jane" });
    await importMail({ db, mailbox: mb, mailAddress: "info@spiralny.com" });
    expect(await db.query("select id, status, provider_id from spiral.messages where person_id = $1 and direction = 'out'", [pid])).toEqual([{ id, status: "sent", provider_id: "g-sent-1" }]);
    // A teammate's own message, now known to have gone: it counts as contacting them.
    expect((await db.query<{ first_contacted_at: Date | null }>("select first_contacted_at from spiral.people where id = $1", [pid]))[0].first_contacted_at).not.toBeNull();
    foundYet = true;
    await expect(reconcile(deps(email))).resolves.toEqual({ confirmed: 0, unknown: 0 });
  });

  it("one left 'sending' by a stopped server is settled too, never stuck", async () => {
    const pid = await person();
    const email: EmailProvider = {
      address: "info@spiralny.com",
      async send() {
        throw new Error("unused");
      },
      async findSent() {
        return { providerId: "g-sent-2", threadKey: "t2" };
      },
    };
    const id = await db.transaction((tx) => queueMessage(tx, { personId: pid, channel: "email", purpose: "automated", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "Hello", bodyText: "Hi", senderId: null }));
    await db.query("update spiral.messages set status = 'sending', claimed_at = now() - interval '5 minutes' where id = $1", [id]);
    const [m] = await db.query<{ rfc_message_id: string }>("select rfc_message_id from spiral.messages where id = $1", [id]);
    await writeMarker(db, "gmail_history_id", "100");
    const mb = box();
    mb.deliver({ id: "g-sent-2", threadId: "t2", labels: ["SENT"], headers: { From: "Spiral NY <info@spiralny.com>", To: "jane@x.com", Subject: "Hello", "Message-ID": m.rfc_message_id }, text: "Hi" });
    await importMail({ db, mailbox: mb, mailAddress: "info@spiralny.com" });
    await expect(reconcile(deps(email))).resolves.toMatchObject({ unknown: 0 });
    expect(await db.query("select status, provider_id from spiral.messages where person_id = $1 and direction = 'out'", [pid])).toEqual([{ status: "sent", provider_id: "g-sent-2" }]);
  });

  it("record() removes an imported copy of the same email if one got in first", async () => {
    const pid = await person();
    const email: EmailProvider = {
      address: "info@spiralny.com",
      async send() {
        throw new Error("unused");
      },
      async findSent() {
        return { providerId: "g-dup", threadKey: "t3" };
      },
    };
    const id = await db.transaction((tx) => queueMessage(tx, { personId: pid, channel: "email", purpose: "automated", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "Hello", bodyText: "Hi", senderId: null }));
    await db.query("update spiral.messages set status = 'sending', claimed_at = now() - interval '5 minutes' where id = $1", [id]);
    const [m] = await db.query<{ rfc_message_id: string }>("select rfc_message_id from spiral.messages where id = $1", [id]);
    // A copy that got in under Gmail's id before this fix existed.
    await db.query(
      `insert into spiral.messages (person_id, channel, direction, status, purpose, body_text, provider, provider_id, rfc_message_id, sent_at)
       values ($1, 'email', 'out', 'sent', 'conversation', 'Hi', 'gmail', 'g-dup', $2, now())`,
      [pid, m.rfc_message_id],
    );
    await expect(reconcile(deps(email))).resolves.toMatchObject({ confirmed: 1 });
    expect(await db.query("select id, status from spiral.messages where person_id = $1", [pid])).toEqual([{ id, status: "sent" }]);
  });
});

describe("a server stopped mid-batch", () => {
  it("only ever has the one message it's sending marked 'sending'; the rest stay queued", async () => {
    const pid = await person();
    for (let i = 0; i < 3; i++)
      await queueMessage(db, { personId: pid, channel: "email", purpose: "conversation", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: `#${i}`, bodyText: "x", senderId: null });
    const seen: string[][] = [];
    const email: EmailProvider = {
      address: "info@spiralny.com",
      async send(m) {
        // What a crash at this moment would leave behind.
        seen.push((await db.query<{ subject: string; status: string }>("select subject, status from spiral.messages order by subject")).map((r) => `${r.subject} ${r.status}`));
        return { providerId: `g-${m.rfcMessageId}`, threadKey: null };
      },
      async findSent() {
        return null;
      },
    };
    expect(await dispatch(deps(email))).toMatchObject({ sent: 3 });
    expect(seen[0]).toEqual(["#0 sending", "#1 queued", "#2 queued"]);
    expect(seen[1]).toEqual(["#0 sent", "#1 sending", "#2 queued"]);
  });
});

describe("addresses", () => {
  it("reads the first address of a To list, even with a comma in a quoted name", () => {
    expect(firstAddress('"Doe, Jane" <jane@x.com>, bo@y.com')).toEqual({ name: "Doe, Jane", address: "jane@x.com" });
    expect(firstAddress("Jane Doe <jane@x.com>")).toMatchObject({ address: "jane@x.com" });
    expect(firstAddress("bo@y.com, jane@x.com")).toMatchObject({ address: "bo@y.com" });
    expect(firstAddress(undefined)).toBeNull();
  });
});

describe("an opt-out the person asked for here", () => {
  it("replaces one copied from HighLevel, so HighLevel lifting its flag can't undo it", async () => {
    const pid = await person();
    const { suppress } = await import("./outbox");
    await db.transaction((tx) => suppress(tx, { channel: "sms", address: "+19175550109", reason: "imported", personId: pid }));
    // They text STOP here: the reason becomes theirs, and it counts as their opt-out (automations stop).
    expect(await db.transaction((tx) => suppress(tx, { channel: "sms", address: "+19175550109", reason: "stop", personId: pid }))).toBe(true);
    expect(await db.query("select reason from spiral.suppressions")).toEqual([{ reason: "stop" }]);
    expect(await db.query("select count(*)::int as n from spiral.lead_events where kind = 'opted_out'")).toEqual([{ n: 2 }]);
    // What the HighLevel change check removes when HighLevel lifts its flag: only imported ones.
    await db.query("delete from spiral.suppressions where channel = 'sms' and address = '+19175550109' and reason = 'imported'");
    expect(await db.query("select reason from spiral.suppressions")).toEqual([{ reason: "stop" }]);
    // Another copy from HighLevel never downgrades it.
    expect(await db.transaction((tx) => suppress(tx, { channel: "sms", address: "+19175550109", reason: "imported", personId: pid }))).toBe(false);
    expect(await db.query("select reason from spiral.suppressions")).toEqual([{ reason: "stop" }]);
  });
});
