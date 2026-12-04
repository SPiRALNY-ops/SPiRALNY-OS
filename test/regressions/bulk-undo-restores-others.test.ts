/**
 * Bulk Remove reports every chosen lead as removed (lib/leads/bulk.ts bulkRemove: `done: ids.length`,
 * removeLead answers ok even when the lead was already gone), and its Undo
 * (components/leads/list-selection.tsx) restores every chosen id. A lead a teammate removed a moment
 * earlier (the list still showed it) comes back to the board with this Undo, undoing their removal,
 * and the count says "Removed 3" when 2 were.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { bulkRemove, bulkRestore } from "@/lib/leads/bulk";
import { removeLead } from "@/lib/leads/mutations";

const ME = "11111111-1111-4111-8111-111111111111";
const TEAMMATE = "22222222-2222-4222-8222-222222222222";
let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

it("Remove counts only what it removed, and its Undo never brings back a lead someone else removed", async () => {
  const ids: string[] = [];
  for (const n of ["A", "B", "C"]) ids.push((await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ($1, $2, 'website') returning id", [n, `${n}@x.com`]))[0].id);
  // A teammate removes B (spam); my list still shows it and I remove A, B and C.
  await removeLead(db, TEAMMATE, { id: ids[1] });
  const r = await bulkRemove(db, ME, { ids });
  // Undo, as the bar does it.
  await bulkRestore(db, ME, { ids });
  const b = await db.query<{ removed: boolean }>("select removed_at is not null as removed from spiral.people where id = $1", [ids[1]]);
  expect({ done: (r as { done: number }).done, bRemoved: b[0].removed }).toEqual({ done: 2, bRemoved: true });
});
