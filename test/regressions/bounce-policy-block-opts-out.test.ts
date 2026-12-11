/**
 * A receiving server's policy/spam block (RFC 3463 status 5.7.x, "security or policy") is opted out
 * as a bad address when its reply text happens to use the words "recipient address rejected" or
 * "mailbox unavailable" (Postfix's and many MTAs' standard wording for policy refusals). bounceKind()
 * tests those words before it falls back to the 5.x.x status, so the explicit 5.7.1 never wins.
 * Now: any explicit 5.x.x code other than 5.1.x / 5.2.1 (and the empty 5.0.0) is a refusal, whatever the words.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { GmailFullMessage, Mailbox } from "@/lib/sources/gmail-workspace";
import { writeMarker } from "@/lib/sync/lease";
import { bounceKind, importMail } from "@/lib/messaging/inbound";
import { queueMessage } from "@/lib/messaging/outbox";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const DSN = "Reporting-MTA: dns; googlemail.com\n\nFinal-Recipient: rfc822; jane@x.com\nAction: failed\nStatus: 5.7.1\nRemote-MTA: dns; mx.x.com.\nDiagnostic-Code: smtp; 554 5.7.1 <jane@x.com>: Recipient address rejected: Access denied\n";

it("bounceKind: an explicit 5.7.1 (policy) is a refusal, whatever words the server's reply uses", () => {
  expect(bounceKind("Delivery Status Notification (Failure)", DSN)).toBe("refused");
  expect(bounceKind("Undeliverable", "Action: failed\nStatus: 5.7.1\nDiagnostic-Code: smtp; 550 5.7.1 Requested action not taken: mailbox unavailable (blocked by policy)\n")).toBe("refused");
});

function bounce(threadId: string): GmailFullMessage {
  return {
    id: "bounce1",
    threadId,
    labelIds: ["INBOX"],
    internalDate: String(Date.now()),
    payload: {
      mimeType: "multipart/report",
      headers: [
        { name: "From", value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" },
        { name: "To", value: "info@spiralny.com" },
        { name: "Subject", value: "Delivery Status Notification (Failure)" },
      ],
      parts: [
        {
          mimeType: "text/plain",
          body: { data: b64("** Message blocked **\n\nYour message to jane@x.com has been blocked.\n\nThe response was:\n\n554 5.7.1 <jane@x.com>: Recipient address rejected: Access denied\n") },
        },
        { mimeType: "message/delivery-status", filename: "", body: { data: b64(DSN) } },
        { mimeType: "text/rfc822-headers", filename: "", body: { data: b64("Message-ID: <w1@spiralny.com>\nSubject: Welcome\n") } },
      ],
    },
  } as never;
}

it("a 5.7.1 policy block never opts the lead out of email", async () => {
  const [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'jane@x.com', 'website') returning id");
  const id = await queueMessage(db, { personId: jane, channel: "email", purpose: "automated", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "Welcome", bodyText: "Welcome", senderId: null });
  await db.query("update spiral.messages set status = 'sent', sent_at = now(), provider = 'gmail', provider_id = 'w1', thread_key = 'tb' where id = $1", [id]);
  await writeMarker(db, "gmail_history_id", "100");
  await writeMarker(db, "gmail_import_at", new Date().toISOString());
  const mail = bounce("tb");
  const box = {
    async profile() { return { emailAddress: "info@spiralny.com", historyId: "101" }; },
    async messagesAddedSince() { return { ids: [mail.id], historyId: "101" }; },
    async metadata() { return { ...mail, payload: { ...mail.payload, parts: [] } }; },
    async full() { return mail; },
  } as unknown as Mailbox;

  await importMail({ db, mailbox: box, mailAddress: "info@spiralny.com" });

  expect(await db.query("select channel, address, reason from spiral.suppressions")).toEqual([]);
  expect((await db.query("select status, error_code from spiral.messages where id = $1", [id]))[0]).toEqual({ status: "failed", error_code: "refused" });
});
