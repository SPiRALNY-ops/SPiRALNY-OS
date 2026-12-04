/**
 * Bug (low): fileName() always runs decodeURIComponent on the URL's last path part, even when
 * Content-Disposition already names the file. A HighLevel file address with a bare "%" in it
 * ("100% Benefits.jpg") throws URIError after the bytes were already put in storage, so the file
 * is never copied (three tries, then given up) and each try leaves an orphan object in storage.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, msg, setup } from "./hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("copies a texted picture whose address has a bare % in its name", async () => {
  const w = emptyWorld();
  const url = "https://files.leadconnectorhq.com/loc1/media/100% Benefits.jpg";
  w.contacts.push(contact("ben", { firstName: "Ben", email: "ben@example.com", phone: "+19175550102", lastActivity: daysAgo(2) }));
  w.messages.push(msg("m-ben-pic", "ben", { source: "app", userId: "u-marcel", body: "Here's the flyer", dateAdded: daysAgo(3), attachments: [url] }));
  w.files[new URL(url).toString()] = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), type: "image/jpeg" };
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();
  const queue = await db.query<{ copied: boolean; error: string | null }>("select copied_at is not null as copied, error from spiral.highlevel_file_queue");
  const stored = (() => {
    try {
      return readdirSync(join(s.filesDir, "files")).length;
    } catch {
      return 0;
    }
  })();
  expect({ queue, stored }).toEqual({ queue: [{ copied: true, error: null }], stored: 1 });
});
