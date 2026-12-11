/**
 * Review round 6's screen findings that are logic underneath (the rest are checked in the browser):
 * - Removing an if-step's only check quietly turned it into "they have an email address". Now the
 *   check is left empty, the step reads "If … (nothing to check yet)" and it can't be published.
 * - A link whose address has round brackets ("…/wiki/X_(y)") was cut at the first ")".
 * - Bulk Tag had no Undo. Now it takes the tag off only the leads that tagging put it on.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { describeStep } from "@/lib/automations/describe";
import { definitionProblems } from "@/lib/automations/validate";
import { bulkTag, bulkUntag } from "@/lib/leads/bulk";
import { addTag } from "@/lib/leads/messaging";
import { linkToken, tokenize } from "@/lib/tokens";

it("an if-step with its check taken away can't be published, and reads as having none", () => {
  const ifStep = { id: "if_1", type: "if", then: [{ id: "end_1", type: "end" }], else: [] };
  const d = { trigger: { event: "form.submitted" }, exits: [], oncePerPerson: false, steps: [ifStep] };
  expect(definitionProblems(d)).toEqual([expect.stringContaining("add a check")]);
  expect(describeStep(ifStep as never).text).toBe("If … (nothing to check yet)");
  // With a check it's fine again.
  expect(definitionProblems({ ...d, steps: [{ ...ifStep, when: { hasPhone: true } }] })).toEqual([]);
});

it("a link to an address with round brackets keeps the whole address", () => {
  const token = linkToken("Read this", "https://en.wikipedia.org/wiki/Mercury_(planet)");
  const [seg] = tokenize(`${token} soon`, { links: true });
  expect(seg).toMatchObject({ type: "link", words: "Read this", href: "https://en.wikipedia.org/wiki/Mercury_%28planet%29", end: token.length });
});

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
let db: Db | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});

beforeEach(async (ctx) => {
  if (!ctx.task.name.startsWith("bulk Tag")) return;
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, role, full_name) values ($1, 'me@spiralny.com', 'owner', 'Marcel'), ($2, 'sam@spiralny.com', 'team', 'Sam')", [ME, SAM]);
});

it("bulk Tag's Undo takes the tag off only the leads it tagged", async () => {
  const [{ id: a }] = await db!.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('A', 'a@x.com', 'website') returning id");
  const [{ id: b }] = await db!.query<{ id: string }>("insert into spiral.people (full_name, email, origin) values ('B', 'b@x.com', 'website') returning id");
  await addTag(db!, SAM, { id: a, name: "VIP" }); // Sam tagged A first
  const tagged = await bulkTag(db!, ME, { ids: [a, b], name: "vip", sure: true });
  expect(tagged).toMatchObject({ ok: true, changed: [b] });
  if (!tagged.ok) return;
  const undone = await bulkUntag(db!, ME, { ids: tagged.changed, name: "vip" });
  expect(undone).toMatchObject({ ok: true, changed: [b] });
  const rows = await db!.query<{ full_name: string }>("select p.full_name from spiral.person_tags pt join spiral.people p on p.id = pt.person_id");
  expect(rows).toEqual([{ full_name: "A" }]);
  expect(await db!.query("select count(*)::int as n from spiral.lead_events where kind = 'tag_removed'")).toEqual([{ n: 1 }]);
});
