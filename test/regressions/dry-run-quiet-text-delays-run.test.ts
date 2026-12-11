/**
 * "Try it" walks the steps "the way the runner does", but when a text falls in quiet hours it moves
 * the whole walk's clock to the morning (`if (quiet) t = quiet`). The runner doesn't wait for a text:
 * it queues it (the outbox holds it until morning) and goes straight on. So every later step is
 * shown at the wrong time, and before-the-meeting steps are judged against the wrong clock: for a
 * meeting at 9:30 AM booked at 11 PM, the real run sends the hour reminder email at 8:30 AM and skips
 * the hour text (quiet hours, "skip"); Try it shows both going at 9:00 AM.
 * Now: only the held text's own time moves; the walk goes straight on, as the runner does.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { DefinitionSchema } from "@/lib/automations/definition";
import { dryRun } from "@/lib/automations/dry-run";

const TZ = "America/New_York";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("a text held for the morning doesn't delay the steps after it", async () => {
  const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Doe', 'jane@x.com', '9175550123', 'website', 'new') returning id");
  const def = DefinitionSchema.parse({
    trigger: { event: "tag.added" },
    steps: [
      { id: "t1", type: "text", body: "Hi {{first_name|there}}. Reply STOP to opt out.", maxLateMinutes: 1440, quietHours: "defer" },
      { id: "e1", type: "email", subject: "Hello", body: "Hi {{first_name|there}}", maxLateMinutes: 1440 },
    ],
  });
  // 11:00 PM in New York.
  const now = new Date("2026-12-05T04:00:00Z");
  const r = await dryRun(db, def, id, { now, timeZone: TZ, appUrl: null });
  if (!r.ok) throw new Error(r.error);
  const email = r.steps.find((s) => s.text.startsWith("Emails"))!;
  // The runner queues the text (held by the outbox) and emails at once.
  expect(email.at).toBe(now.toISOString());
});
