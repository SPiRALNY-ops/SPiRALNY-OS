/**
 * upsertImportedPerson says "Tags, as HighLevel has them (adding only: a tag removed here stays
 * removed until HighLevel adds it again)", but it inserts every tag HighLevel has each time the
 * contact is synced. A tag the team took off in Spiral OS (a wrong "no show", "abandoned leads")
 * is back after the next sync of that contact: any change check once HighLevel touches the contact,
 * or "Read everything again".
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { removeTag } from "@/lib/leads/messaging";
import { contact, daysAgo, emptyWorld, OWNER, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a tag the team removed stays removed while HighLevel hasn't added it again", async () => {
  const w = emptyWorld();
  w.contacts.push(contact("noa", { firstName: "Noa", email: "noa@example.com", tags: ["100% benefits", "no show"], lastActivity: daysAgo(3) }));
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  // "No show" was wrong (Noa came to the meeting): the team takes it off in Spiral OS.
  const [{ id }] = await db.query<{ id: string }>("select id from spiral.people where email = 'noa@example.com'");
  const [tag] = await db.query<{ id: string }>("select id from spiral.tags where lower(name) = 'no show'");
  expect(await removeTag(db, OWNER, { id, tagId: tag.id })).toMatchObject({ ok: true });

  // Nothing changes in HighLevel; "Read everything again" runs.
  await startRun(db, "import", null, { full: true });
  await s.runToEnd();
  const tags = (await db.query<{ name: string }>("select t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1 order by 1", [id])).map((r) => r.name);
  expect(tags).toEqual(["100% benefits"]);
});
