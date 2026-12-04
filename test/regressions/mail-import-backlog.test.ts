/**
 * Regression (a bug fixed in review): importMail runs out of its time budget and returns without moving the history marker. The
 * next run starts from the same historyId, and every message that was *skipped* (not a lead's mail:
 * vendors, newsletters) is fetched again, because only stored messages are in `known`. With more
 * non-lead mail in the backlog than one run's budget can look at (an outage of a few hours, a mail
 * flood), the import never gets past them: a lead's reply after them is never read, the marker and
 * gmail_import_at never move, and reply-stopping automations defer forever.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { GmailFullMessage, Mailbox } from "@/lib/sources/gmail-workspace";
import { readMarker, writeMarker } from "@/lib/sync/lease";
import { importMail } from "@/lib/messaging/inbound";

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

type Mail = { id: string; from: string; text: string };

/** A mailbox with real history: messagesAddedSince(start) lists every message added after `start`. */
function slowMailbox(mails: Mail[], delayMs: number) {
  const metadataCalls: string[] = [];
  const toGmail = (m: Mail, full: boolean): GmailFullMessage => ({
    id: m.id,
    threadId: `t-${m.id}`,
    labelIds: ["INBOX"],
    internalDate: String(Date.parse("2026-12-02T20:00:00Z")),
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        { name: "From", value: m.from },
        { name: "To", value: "info@spiralny.com" },
        { name: "Subject", value: "Hello" },
        { name: "Message-ID", value: `<${m.id}@x.com>` },
      ],
      parts: full ? [{ mimeType: "text/plain", body: { data: Buffer.from(m.text).toString("base64url") } }] : [],
    },
  } as never);
  const box: Mailbox = {
    async send() {
      throw new Error("not used");
    },
    async profile() {
      return { emailAddress: "info@spiralny.com", historyId: String(100 + mails.length) };
    },
    async messagesAddedSince(start: string) {
      const from = Number(start) - 100;
      return { ids: mails.slice(from).map((m) => m.id), historyId: String(100 + mails.length) };
    },
    async search() {
      return [];
    },
    async metadata(id: string) {
      metadataCalls.push(id);
      await new Promise((r) => setTimeout(r, delayMs));
      return toGmail(mails.find((m) => m.id === id)!, false);
    },
    async full(id: string) {
      return toGmail(mails.find((m) => m.id === id)!, true);
    },
    async attachment() {
      return Buffer.alloc(0);
    },
  } as never;
  return { box, metadataCalls };
}

it("a backlog of non-lead mail larger than one run's budget is still worked through, and the lead's reply behind it is read", async () => {
  const [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane', 'jane@x.com', 'website') returning id");
  await writeMarker(db, "gmail_history_id", "100");
  await writeMarker(db, "gmail_import_at", new Date().toISOString());
  // 12 vendor emails, then Jane's reply. Each metadata read takes 25 ms; a run has 60 ms.
  const mails: Mail[] = [...Array.from({ length: 12 }, (_, i) => ({ id: `v${i}`, from: `sales${i}@vendor.com`, text: "Buy" })), { id: "jane1", from: "jane@x.com", text: "Yes, call me" }];
  const { box } = slowMailbox(mails, 25);
  for (let run = 0; run < 15; run++) await importMail({ db, mailbox: box, mailAddress: "info@spiralny.com", budgetMs: 60 });
  const stored = await db.query("select provider_id from spiral.messages where person_id = $1", [jane]);
  expect(stored).toEqual([{ provider_id: "jane1" }]);
  expect(await readMarker(db, "gmail_history_id")).toBe("113");
});
