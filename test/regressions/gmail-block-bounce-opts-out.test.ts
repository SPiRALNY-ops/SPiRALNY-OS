/**
 * bounceKind() reads RFC 3464's "Action:" and "Status:" lines from `text`, but handleBounce builds
 * `text` with readPayload(), which keeps only the text/plain and text/html parts. In a real
 * multipart/report those lines live in the separate message/delivery-status part, so they are never
 * seen. Gmail's own human-readable part for a spam/policy block ("** Message blocked ** ... The
 * response was: 550 5.7.1 ...") matches none of the words either, so the kind is "unknown", which is
 * handled as a bad address: the lead is opted out of every email ("the email bounced") for a
 * one-off refusal, exactly what the new "refused" kind was meant to prevent.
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

const b64 = (s: string) => Buffer.from(s).toString("base64url");

/** Gmail's bounce for a message the receiving server refused as spam (5.7.1), as the Gmail API returns it. */
function gmailBlockBounce(threadId: string): GmailFullMessage {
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
        { name: "Content-Type", value: 'multipart/report; report-type=delivery-status; boundary="b1"' },
      ],
      parts: [
        {
          mimeType: "multipart/related",
          parts: [
            {
              mimeType: "multipart/alternative",
              parts: [
                {
                  mimeType: "text/plain",
                  body: {
                    data: b64(
                      "\n** Message blocked **\n\nYour message to jane@x.com has been blocked. See technical details below for more information.\n\nThe response was:\n\n550 5.7.1 [203.0.113.5] Our system has detected that this message is likely unsolicited mail. To reduce the amount of spam, this message has been blocked.\n",
                    ),
                  },
                },
                { mimeType: "text/html", body: { data: b64("<html><body><h2>Message blocked</h2><p>Your message to <a>jane@x.com</a> has been blocked.</p><p>The response was:</p><p>550 5.7.1 likely unsolicited mail</p></body></html>") } },
              ],
            },
          ],
        },
        {
          mimeType: "message/delivery-status",
          filename: "",
          body: {
            data: b64(
              "Reporting-MTA: dns; googlemail.com\n\nFinal-Recipient: rfc822; jane@x.com\nAction: failed\nStatus: 5.7.1\nRemote-MTA: dns; mx.x.com.\nDiagnostic-Code: smtp; 550 5.7.1 likely unsolicited mail\n",
            ),
          },
        },
        { mimeType: "text/rfc822-headers", filename: "", body: { data: b64("Message-ID: <w1@spiralny.com>\nSubject: Welcome\n") } },
      ],
    },
  } as never;
}

function box(mail: GmailFullMessage): Mailbox {
  return {
    async profile() {
      return { emailAddress: "info@spiralny.com", historyId: "101" };
    },
    async messagesAddedSince() {
      return { ids: [mail.id], historyId: "101" };
    },
    async metadata() {
      return { ...mail, payload: { ...mail.payload, parts: [] } } as never;
    },
    async full() {
      return mail;
    },
  } as never;
}

it("a spam/policy block (5.7.1) marks the email not delivered and never opts the lead out", async () => {
  const [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'jane@x.com', 'website') returning id");
  const id = await queueMessage(db, { personId: jane, channel: "email", purpose: "automated", to: "jane@x.com", fromAddress: "info@spiralny.com", subject: "Welcome", bodyText: "Welcome", senderId: null });
  await db.query("update spiral.messages set status = 'sent', sent_at = now(), provider = 'gmail', provider_id = 'w1', thread_key = 'tb' where id = $1", [id]);
  await writeMarker(db, "gmail_history_id", "100");
  await writeMarker(db, "gmail_import_at", new Date().toISOString());

  await importMail({ db, mailbox: box(gmailBlockBounce("tb")), mailAddress: "info@spiralny.com" });

  expect(await db.query("select channel, address, reason from spiral.suppressions")).toEqual([]);
  expect((await db.query<{ status: string; error_code: string }>("select status, error_code from spiral.messages where id = $1", [id]))[0]).toEqual({ status: "failed", error_code: "refused" });
});
