import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string; email: string; name: string } }));
const refreshed = vi.hoisted(() => ({ count: 0 }));
const store = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("next/cache", () => ({ refresh: () => void refreshed.count++ }));
vi.mock("@/lib/db", () => ({ getDb: async () => store.db }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    if (!session.user) throw new Error("NEXT_REDIRECT /sign-in"); // what redirect() does
    return session.user;
  },
  canSee: () => true,
}));

const actions = await import("./actions");

let db: Db;
beforeAll(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  store.db = db;
});
afterAll(async () => db.close());
beforeEach(() => {
  session.user = { id: "11111111-1111-4111-8111-111111111111", role: "team", email: "t@spiralny.com", name: "T" };
  refreshed.count = 0;
});

describe("Leads actions", () => {
  it("refuse anyone who isn't signed in, before reading the input", async () => {
    session.user = null;
    await expect(actions.createLead({ fullName: "X", email: "x@x.com" })).rejects.toThrow(/sign-in/);
    await expect(actions.moveStage({ id: "nope" })).rejects.toThrow(/sign-in/);
    expect(refreshed.count).toBe(0);
  });

  it("reject bad input with a plain message, without touching the database", async () => {
    expect(await actions.moveStage({ id: "not-a-uuid", from: "new", to: "signed" })).toMatchObject({ ok: false });
    expect(await actions.moveStage({ id: crypto.randomUUID(), from: "new", to: "hired" })).toMatchObject({ ok: false });
    expect(await actions.updateField({ id: crypto.randomUUID(), field: "stage", value: "signed" })).toMatchObject({ ok: false });
    expect(await actions.createLead({ fullName: "No Contact" })).toMatchObject({
      ok: false,
      error: "Add an email or a phone number, so we can reach them.",
    });
    expect(refreshed.count).toBe(0);
  });

  it("make the change and re-render the page", async () => {
    const made = await actions.createLead({ fullName: "Real Lead", email: "real@x.com", phone: "", plan: "", state: "", source: "", note: "", assignedTo: "" });
    expect(made).toMatchObject({ ok: true });
    expect(refreshed.count).toBe(1);
    const id = (made as { id: string }).id;
    expect(await actions.moveStage({ id, from: "new", to: "thinking" })).toEqual({ ok: true });
    expect(await db.query("select stage from spiral.people where id = $1", [id])).toEqual([{ stage: "thinking" }]);
  });
});
