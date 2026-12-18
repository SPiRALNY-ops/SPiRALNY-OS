/**
 * Regression (a bug fixed in review): "Send again" on an email that didn't go out queued a copy without
 * its Reply-To and without its files. The agreement and W-9 email sent again would have arrived with no
 * PDFs, and the signed copies would have gone back to info@ alone instead of info@ and support@.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";
import { queueResend } from "@/lib/leads/messaging";

const ME = "11111111-1111-4111-8111-111111111111";
let db: Db;
let jane: string;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" } });
  [{ id: jane }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('Jane Doe', 'jane@x.com', 'website') returning id");
});
afterEach(async () => db.close());

it("an email sent again keeps where replies go and the files it carries", async () => {
  const [{ id }] = await db.query<{ id: string }>(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, to_address, subject, body_text, error, reply_to)
     values ($1, 'email', 'out', 'failed', 'automated', 'jane@x.com', 'Your agreement', 'Attached.', 'Gmail said no',
             array['info@spiralny.com', 'support@spiralny.com']) returning id`,
    [jane],
  );
  await db.query(
    `insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path, provider_ref) values
       ($1, 'Agreement.pdf', 'application/pdf', 1200, 'automation-files/a.pdf', null),
       ($1, 'W-9.pdf', 'application/pdf', 900, 'automation-files/w9.pdf', null)`,
    [id],
  );
  const r = await queueResend(db, ME, { messageId: id });
  expect(r.ok).toBe(true);
  const copy = (r as { messageId: string }).messageId;
  const [row] = await db.query<{ reply_to: string[] | null; status: string }>("select reply_to, status from spiral.messages where id = $1", [copy]);
  expect(row).toEqual({ reply_to: ["info@spiralny.com", "support@spiralny.com"], status: "queued" });
  const files = await db.query<{ filename: string; storage_path: string }>(
    "select filename, storage_path from spiral.message_attachments where message_id = $1 order by filename",
    [copy],
  );
  expect(files).toEqual([
    { filename: "Agreement.pdf", storage_path: "automation-files/a.pdf" },
    { filename: "W-9.pdf", storage_path: "automation-files/w9.pdf" },
  ]);
  // The failed one keeps its own files (the history still shows what it carried).
  expect(await db.query("select 1 from spiral.message_attachments where message_id = $1", [id])).toHaveLength(2);
});

it("an email with no Reply-To and no files is sent again as it was", async () => {
  const [{ id }] = await db.query<{ id: string }>(
    `insert into spiral.messages (person_id, channel, direction, status, purpose, to_address, subject, body_text, error)
     values ($1, 'email', 'out', 'failed', 'conversation', 'jane@x.com', 'Hello', 'Hi Jane', 'Gmail said no') returning id`,
    [jane],
  );
  const r = await queueResend(db, ME, { messageId: id });
  expect(r.ok).toBe(true);
  const copy = (r as { messageId: string }).messageId;
  expect(await db.query("select reply_to from spiral.messages where id = $1", [copy])).toEqual([{ reply_to: null }]);
  expect(await db.query("select 1 from spiral.message_attachments where message_id = $1", [copy])).toEqual([]);
});
