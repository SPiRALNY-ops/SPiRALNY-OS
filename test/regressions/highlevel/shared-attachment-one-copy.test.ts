/**
 * HighLevel's bulk texts and workflow emails carry the same media address for every recipient (the
 * flyer is uploaded once to the media library). The file queue is keyed by the address alone
 * (highlevel_file_queue.url is the primary key, `on conflict (url) do nothing`), so only the
 * first message queued gets its picture: every other lead's copy of that text arrives without it.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, daysAgo, emptyWorld, msg, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a picture sent to many leads is attached to each of their messages", async () => {
  const w = emptyWorld();
  const flyer = "https://files.leadconnectorhq.com/loc1/media/open-house-flyer.png";
  w.files[flyer] = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), type: "image/png" };
  for (const id of ["ann", "ben"]) {
    w.contacts.push(contact(id, { email: `${id}@example.com`, phone: id === "ann" ? "+16465550101" : "+16465550102", lastActivity: daysAgo(3) }));
    w.submissions.push({ id: `s-${id}`, contactId: id, formId: "f-contact", createdAt: daysAgo(12), others: { email: `${id}@example.com` } });
    w.messages.push(msg(`m-${id}-flyer`, id, { source: "bulk_actions", body: "Open house this Saturday!", attachments: [flyer], dateAdded: daysAgo(5) }));
  }
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  const rows = await db.query<{ provider_id: string; n: number }>(
    `select m.provider_id, (select count(*)::int from spiral.message_attachments a where a.message_id = m.id) as n
       from spiral.messages m where m.provider_id in ('m-ann-flyer', 'm-ben-flyer') order by m.provider_id`,
  );
  expect(rows).toEqual([
    { provider_id: "m-ann-flyer", n: 1 },
    { provider_id: "m-ben-flyer", n: 1 },
  ]);
});
