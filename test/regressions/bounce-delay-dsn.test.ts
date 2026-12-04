/**
 * Regression (a bug fixed in review): handleBounce treats every mailer-daemon message in the email's thread as a permanent bounce.
 * Gmail also sends "Delivery Status Notification (Delay)" ("Delivery incomplete ... Gmail will retry
 * for 46 more hours") from the same address, filed in the same thread, naming the recipient. That
 * temporary delay marks the email failed and opts the lead out of all email ("the email bounced"),
 * though Gmail goes on to deliver it.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { GmailFullMessage, Mailbox } from "@/lib/sources/gmail-workspace";
import { writeMarker } from "@/lib/sync/lease";
import { importMail } from "@/lib/messaging/inbound";
import { queueMessage } from "@/lib/messaging/outbox";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

type FakeMail = { id: string; threadId: string; headers: Record<string, string>; text: string };
function box(mails: FakeMail[]): Mailbox {
  const toGmail = (m: FakeMail, full: boolean): GmailFullMessage =>
    ({
      id: m.id,
      threadId: m.threadId,
      labelIds: ["INBOX"],
      internalDate: String(Date.now()),
      payload: {
        mimeType: "multipart/report",
        headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })),
        parts: full ? [{ mimeType: "text/plain", body: { data: Buffer.from(m.text).toString("base64url") } }] : [],
      },
    }) as never;
  return {
    async profile() {
      return { emailAddress: "info@spiralny.com", historyId: "101" };
    },
    async messagesAddedSince() {
      return { ids: mails.map((m) => m.id), historyId: "101" };
    },
    async metadata(id: string) {
      return toGmail(mails.find((m) => m.id === id)!, false);
    },
    async full(id: string) {
      return toGmail(mails.find((m) => m.id === id)!, true);
    },
  } as never;
}

it("Gmail's 'delivery delayed' notice is not a bounce: no opt-out, the email isn't marked failed", async () => {
  const [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'jane@x.com', 'website') returning id");
  const id = await queueMessage(db, { personId: jane, channel: "email", purpose: "automated", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "Welcome", bodyText: "Welcome", senderId: null });
  await db.query("update spiral.messages set status = 'sent', sent_at = now(), provider = 'gmail', provider_id = 'w1', thread_key = 'tb' where id = $1", [id]);
  await writeMarker(db, "gmail_history_id", "100");
  await writeMarker(db, "gmail_import_at", new Date().toISOString());
  const delay: FakeMail = {
    id: "d1",
    threadId: "tb",
    headers: { From: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", Subject: "Delivery Status Notification (Delay)" },
    text:
      "** Delivery incomplete **\n\nThere was a temporary problem delivering your message to jane@x.com. Gmail will retry for 46 more hours. You'll be notified if the delivery fails permanently.\n\nReporting-MTA: dns; googlemail.com\nFinal-Recipient: rfc822; jane@x.com\nAction: delayed\nStatus: 4.4.1",
  };
  await importMail({ db, mailbox: box([delay]), mailAddress: "info@spiralny.com" });
  expect(await db.query("select channel, address, reason from spiral.suppressions")).toEqual([]);
  expect((await db.query<{ status: string }>("select status from spiral.messages where id = $1", [id]))[0].status).toBe("sent");
});
