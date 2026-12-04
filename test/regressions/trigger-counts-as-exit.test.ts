/**
 * Runs now start at their event's time (`started_at = new Date(e.at).toISOString()`, engine.ts
 * handleEvent), but a JS Date has only milliseconds while Postgres keeps microseconds. The message
 * that started the run, written by `now()` in the same transaction as its event, is then up to
 * 999 µs *after* `started_at`, and stateExit's SQL check ("select 1 from spiral.messages where ... and
 * created_at > $since") finds the trigger itself as "a reply since the run started": a run of a
 * "when they text us" automation that stops on a reply ends before its first step ("they replied").
 * Embedded PGlite's clock has only milliseconds, so this needs a real Postgres (a throwaway one):
 *   TEST_DATABASE_URL=postgres://postgres@localhost:5497/spiral_test_b4
 * The same holds for "booked" (appointments.created_at) and "opted_out" (suppressions.created_at)
 * whenever the triggering transaction itself wrote those rows with now().
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPostgres } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { receiveSms } from "@/lib/messaging/inbound";
import { ownDatabase } from "@/test/own-database";

const url = process.env.TEST_DATABASE_URL;
const safe = Boolean(url && /spiral_test/.test(new URL(url).pathname));
describe.skipIf(!safe)("on a real Postgres (microsecond clocks)", () => {
  const TZ = "America/New_York";
  let db: Db;
  let deps: EngineDeps;

  beforeAll(async () => {
    // Its own database: the concurrency tests rebuild the spiral schema in the given one at the same time.
    db = openPostgres(await ownDatabase(url!, "exit"));
    await runMigrations(db, { local: true });
    deps = { db, timeZone: TZ, appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => new Date(Date.now() + 1000) };
  });
  afterAll(async () => db?.close());

  const tickAll = async () => {
    for (let i = 0; i < 10; i++) {
      const e = await processEvents(deps);
      const r = await runDue(deps, { budgetMs: 0 });
      if (!e.processed && !r.claimed) return;
    }
  };

  it("a text that starts 'when they text us' isn't its own reply: the answer goes out", async () => {
    await syncLibrary(db, [
      {
        key: "text_back",
        name: "Answer a text",
        description: "",
        definition: {
          trigger: { event: "message.received", match: { channel: "sms" } },
          exits: ["replied", "removed", "opted_out"],
          steps: [{ id: "thanks", type: "email", subject: "Thanks for your text", body: "Hi {{first_name|there}}, we got your text.", maxLateMinutes: 60 }],
        },
      },
    ]);
    await setMode(db, "text_back", "on", null);
    await new Promise((r) => setTimeout(r, 20));
    const [{ id }] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Doe', 'jane@example.com', '9175550123', 'website', 'contacted') returning id",
    );
    for (let i = 0; i < 3; i++) {
      await receiveSms(db, { sid: `SM${i}`, from: "+19175550123", to: "+16465510590", body: `Hi there ${i}`, media: [], optOutType: null }, { appUrl: null });
      await tickAll();
    }
    const runs = await db.query<{ status: string; exit_reason: string | null }>("select status, exit_reason from spiral.automation_runs where person_id = $1 order by started_at", [id]);
    expect(runs.length).toBe(3);
    expect(runs.map((r) => r.exit_reason)).toEqual([null, null, null]);
    const sent = await db.query("select 1 from spiral.messages where person_id = $1 and automation_run_id is not null", [id]);
    expect(sent.length).toBe(3);
  });
});
