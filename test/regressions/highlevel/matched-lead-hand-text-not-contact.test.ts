/**
 * Round 4 made a change check's people phase read a newly linked contact's texts and calls in full
 * (readPerson `texts`). For someone already on the board (matched by email: they filled Spiral OS's
 * contact form), `existedBefore` is false (row.person_id was null), so those texts never count as
 * contact; and the messages phase that used to count them (`l.existed && since && reachedThem`)
 * now finds them already saved and does nothing. A lead the team texted by hand from HighLevel
 * during the side-by-side week stays in New, with first_contacted_at set behind its back.
 * Now: in a change check, anyone in Spiral OS before the run (linked or just matched) is counted as contacted.
 */
import { afterEach, expect, it } from "vitest";
import { startRun } from "@/lib/highlevel/run";
import { contact, emptyWorld, msg, NOW, setup } from "@/test/regressions/highlevel/hl-fake";
import type { Db } from "@/lib/db/types";

let db: Db;
afterEach(async () => db?.close());

it("a lead on the board that the team texted by hand from HighLevel moves to Contacted", async () => {
  const w = emptyWorld();
  const s = await setup(w);
  db = s.db;
  await startRun(db, "import", null);
  await s.runToEnd();

  // Jane filled Spiral OS's contact form: she's New on the board.
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Roe', 'jane@example.com', '6465550188', 'website', 'new') returning id",
  );

  // During the side-by-side week a teammate texts her by hand from HighLevel (numbers not moved yet).
  const later = new Date(NOW.getTime() + 60_000).toISOString();
  w.contacts.push(contact("jane", { firstName: "Jane", lastName: "Roe", email: "jane@example.com", phone: "+16465550188", dateUpdated: later, lastActivity: later }));
  w.messages.push(msg("m-jane-hi", "jane", { direction: "outbound", status: "delivered", body: "Hi Jane, it's Marcel from SPiRALNY. When's good for a call?", dateAdded: later }));
  s.deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
  await startRun(db, "changes", null);
  await s.runToEnd();

  const [jane] = await db.query<{ stage: string; first: boolean; texts: number }>(
    `select stage, first_contacted_at is not null as first,
            (select count(*)::int from spiral.messages m where m.person_id = p.id and m.provider_id = 'm-jane-hi') as texts
       from spiral.people p where id = $1`,
    [id],
  );
  expect(jane.texts).toBe(1);
  expect(jane.first).toBe(true);
  // The text reached her: as with a text sent from Spiral OS, New becomes Contacted.
  expect(jane.stage).toBe("contacted");
});
