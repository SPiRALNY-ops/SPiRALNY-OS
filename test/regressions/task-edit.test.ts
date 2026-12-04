/**
 * Tasks couldn't be changed or moved to another day (the only way was delete and add again, losing
 * who added it and when), and one click deleted a task for good. `editTask` changes what was given,
 * a quick move changes only the day (keeping a teammate's new words and the time of day), and each
 * change is one "task_edited" history line.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { addTask, editTask, removeLead } from "@/lib/leads/mutations";
import { buildHistory, type EventRow } from "@/lib/leads/history";
import { EditTask, MoveTask } from "@/lib/leads/schemas";

const ME = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
let db: Db;
let person: string;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'me@spiralny.com', 'Mia', 'team'), ($2, 'sam@spiralny.com', 'Sam', 'team')", [ME, SAM]);
  [{ id: person }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage) values ('Jane Doe', 'jane@x.com', 'website', 'new') returning id");
});
afterEach(async () => db.close());

const theTask = async () =>
  (
    await db.query<{ id: string; title: string; due_on: string | null; due_time: string | null; assigned_to: string | null }>(
      "select id, title, due_on::text as due_on, to_char(due_time, 'HH24:MI') as due_time, assigned_to::text as assigned_to from spiral.lead_tasks",
    )
  )[0];
const edits = () => db.query<EventRow>("select id, at, actor_id, null as actor_name, kind, data from spiral.lead_events where kind = 'task_edited' order by at");
const words = async () =>
  buildHistory({ events: await edits(), forms: [], instantly: [], actorName: () => "Mia", moment: () => "" }).map((h) => h.text);

it("a task's words, day, time and who it's for can be changed, with one history line", async () => {
  await addTask(db, ME, { id: person, title: "Call back", dueOn: "2026-12-07", dueTime: "16:00", assignedTo: ME });
  const { id } = await theTask();
  const input = EditTask.parse({ taskId: id, title: "Call back about the 90% plan", dueOn: "2026-12-08", dueTime: "", assignedTo: SAM });
  expect(await editTask(db, ME, input)).toEqual({ ok: true });
  expect(await theTask()).toMatchObject({ title: "Call back about the 90% plan", due_on: "2026-12-08", due_time: null, assigned_to: SAM });
  expect(await words()).toEqual([expect.stringContaining("changed a task from “Call back” to “Call back about the 90% plan”")]);
  // Saving it again unchanged writes nothing more.
  expect(await editTask(db, ME, input)).toEqual({ ok: true });
  expect(await edits()).toHaveLength(1);
});

it("a quick move changes only the day: the time of day and a teammate's new words stay", async () => {
  await addTask(db, ME, { id: person, title: "Call back", dueOn: "2026-12-07", dueTime: "16:00", assignedTo: null });
  const { id } = await theTask();
  // Sam renamed it a moment ago; Mia's quick move was made from the old page.
  await editTask(db, SAM, { taskId: id, title: "Call back after 5" });
  expect(await editTask(db, ME, MoveTask.parse({ taskId: id, dueOn: "2026-12-14" }))).toEqual({ ok: true });
  expect(await theTask()).toMatchObject({ title: "Call back after 5", due_on: "2026-12-14", due_time: "16:00" });
  expect((await words())[0]).toContain("moved a task to Mon, Dec 14, 4:00 PM: Call back after 5");
});

it("taking the day off takes its time off too; a deleted task or a removed lead says so", async () => {
  await addTask(db, ME, { id: person, title: "Call back", dueOn: "2026-12-07", dueTime: "16:00", assignedTo: null });
  const { id } = await theTask();
  expect(await editTask(db, ME, EditTask.parse({ taskId: id, title: "Call back", dueOn: "", dueTime: "", assignedTo: "" }))).toEqual({ ok: true });
  expect(await theTask()).toMatchObject({ due_on: null, due_time: null });
  expect((await words())[0]).toContain("took the due date off a task: Call back");
  expect(EditTask.safeParse({ taskId: id, title: "Call back", dueOn: "", dueTime: "09:00" }).success).toBe(false);

  await removeLead(db, ME, { id: person });
  expect(await editTask(db, ME, { taskId: id, title: "Again" })).toMatchObject({ ok: false });
  await db.query("delete from spiral.lead_tasks");
  expect(await editTask(db, ME, { taskId: id, title: "Again" })).toEqual({ ok: false, error: "That task was deleted. Refresh to see the latest." });
});
