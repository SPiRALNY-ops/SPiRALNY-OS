/**
 * Newsletters' server actions, as the pages call them: who may do what (anyone on the team writes,
 * tests and deletes a draft; only Marcel and OpsLabs schedule, cancel and stop), input checked before
 * anything is read or changed, a time given on New York's clock, and "Send a test to me" going to
 * your own address only, filled with your name, with no unsubscribe link and never to a lead.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";

type U = { id: string; role: "owner" | "team" | "opslabs"; email: string; name: string };
const session = vi.hoisted(() => ({ user: null as null | U }));
const calls = vi.hoisted(() => ({ refresh: 0, kick: 0, sendNow: [] as string[] }));
const store = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("next/cache", () => ({ refresh: () => void calls.refresh++ }));
vi.mock("@/lib/db", () => ({ getDb: async () => store.db }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    if (!session.user) throw new Error("NEXT_REDIRECT /sign-in"); // what redirect() does
    return session.user;
  },
  isManager: (u: U) => u.role === "owner" || u.role === "opslabs",
  canSee: () => true,
}));
// Nothing leaves: the real send and the newsletter tick are stand-ins that only count their calls.
vi.mock("@/lib/messaging/server", () => ({ sendNow: async (id: string) => void calls.sendNow.push(id) }));
vi.mock("@/lib/newsletters/server", () => ({ kickNewsletters: () => void calls.kick++ }));

const actions = await import("./newsletter-actions");

const TEAM: U = { id: "22222222-2222-4222-8222-222222222222", role: "team", email: "Tina@Example.com", name: "Tina Team" };
const MARCEL: U = { id: "33333333-3333-4333-8333-333333333333", role: "owner", email: "m@example.com", name: "Marcel Bellucci" };
const ADDRESS = "SPiRALNY, 123 Main St, New York, NY 10001";
const AUDIENCE = { stages: ["new", "contacted", "thinking", "getting_license", "signed"], tags: [] };
const DRAFT = { name: "December news", subject: "News for {{first_name|you}}", body: "Hi {{first_name|there}},\n\nWe moved.", audience: AUDIENCE };

let db: Db;
beforeAll(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  store.db = db;
  await writeSettings(db, MARCEL.id, { ...DEFAULT_SETTINGS, companyAddress: ADDRESS });
  for (const u of [TEAM, MARCEL]) {
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, $2, $3, $4)", [u.id, u.email, u.name, u.role]);
  }
  await db.query("insert into spiral.people (full_name, email, origin, stage) values ('Jane Doe', 'jane@x.com', 'website', 'new')");
});
afterAll(async () => db.close());
beforeEach(() => {
  session.user = TEAM;
  calls.refresh = 0;
  calls.kick = 0;
  calls.sendNow = [];
});

const row = async (id: string) =>
  (await db.query<{ status: string; send_at: Date | null; updated_at: Date; name: string }>("select status, send_at, updated_at, name from spiral.newsletters where id = $1", [id]))[0];

/** A saved draft (as the team writes it), returning its id and the version it's at. */
async function draft(over: Partial<typeof DRAFT> = {}) {
  const made = await actions.createNewsletterAction({ name: over.name ?? DRAFT.name });
  if (!made.ok) throw new Error(made.error);
  const saved = await actions.saveNewsletterAction({ id: made.id, base: (await row(made.id)).updated_at.toISOString(), draft: { ...DRAFT, ...over } });
  if (!saved.ok) throw new Error(saved.error);
  return { id: made.id, base: saved.updatedAt };
}

/** A New York day 10 days from now, "YYYY-MM-DD". */
const dayAhead = (days = 10) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

describe("newsletter actions", () => {
  it("refuse anyone who isn't signed in, before reading the input", async () => {
    session.user = null;
    const id = crypto.randomUUID();
    for (const run of [
      () => actions.createNewsletterAction({ name: "X" }),
      () => actions.saveNewsletterAction({ id, base: new Date().toISOString(), draft: DRAFT }),
      () => actions.countAudienceAction(AUDIENCE),
      () => actions.sendNewsletterTestAction({ subject: "Hi", body: "Hi" }),
      () => actions.scheduleNewsletterAction({ id, base: new Date().toISOString(), when: { kind: "now" } }),
      () => actions.unscheduleNewsletterAction({ id }),
      () => actions.stopNewsletterAction({ id }),
      () => actions.duplicateNewsletterAction({ id }),
      () => actions.deleteNewsletterAction({ id }),
    ]) {
      await expect(run()).rejects.toThrow(/sign-in/);
    }
    expect(calls.refresh).toBe(0);
    expect(await db.query("select 1 from spiral.newsletters")).toEqual([]);
  });

  it("reject bad input in words, changing nothing", async () => {
    expect(await actions.createNewsletterAction({ name: "  " })).toEqual({ ok: false, error: "Give the newsletter a name." });
    expect(await actions.createNewsletterAction({ name: "x".repeat(81) })).toMatchObject({ ok: false, error: expect.stringMatching(/under 80/) });
    expect(await actions.saveNewsletterAction({ id: "not-a-uuid", base: new Date().toISOString(), draft: DRAFT })).toMatchObject({ ok: false });
    expect(await actions.countAudienceAction({ stages: ["hired"], tags: [] })).toMatchObject({ ok: false });
    expect(await actions.deleteNewsletterAction({ id: "nope" })).toMatchObject({ ok: false });
    expect(calls.refresh).toBe(0);
    expect(await db.query("select 1 from spiral.newsletters")).toEqual([]);
  });

  it("let the team write, count, duplicate and delete drafts, but not send them", async () => {
    const { id, base } = await draft();
    expect(await actions.countAudienceAction(AUDIENCE)).toMatchObject({ ok: true, count: { people: 1 } });
    const copy = await actions.duplicateNewsletterAction({ id });
    expect(copy).toMatchObject({ ok: true });
    expect((await row((copy as { id: string }).id)).name).toBe("Copy of December news");
    expect(await actions.deleteNewsletterAction({ id: (copy as { id: string }).id })).toEqual({ ok: true });

    const refused = { ok: false, error: "Only Marcel or OpsLabs can send newsletters." };
    expect(await actions.scheduleNewsletterAction({ id, base, when: { kind: "now" } })).toEqual(refused);
    expect(await actions.unscheduleNewsletterAction({ id })).toEqual(refused);
    expect(await actions.stopNewsletterAction({ id })).toEqual(refused);
    expect((await row(id)).status).toBe("draft");
    expect(calls.kick).toBe(0);
    await actions.deleteNewsletterAction({ id });
  });

  it("let Marcel schedule on New York's clock, cancel, and send now", async () => {
    const { id, base } = await draft();
    session.user = MARCEL;
    // A day that doesn't exist, or a time that doesn't, is refused before anything is read.
    expect(await actions.scheduleNewsletterAction({ id, base, when: { kind: "later", day: "2026-02-31", time: "09:30" } })).toMatchObject({ ok: false, error: "Pick a day." });
    expect(await actions.scheduleNewsletterAction({ id, base, when: { kind: "later", day: "2026-13-01", time: "09:30" } })).toMatchObject({ ok: false, error: "Pick a day." });
    expect(await actions.scheduleNewsletterAction({ id, base, when: { kind: "later", day: dayAhead(), time: "24:00" } })).toMatchObject({ ok: false, error: "Pick a time." });
    expect((await row(id)).status).toBe("draft");

    const day = dayAhead();
    expect(await actions.scheduleNewsletterAction({ id, base, when: { kind: "later", day, time: "09:30" } })).toEqual({ ok: true });
    const at = (await row(id)).send_at!;
    expect(at.toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })).toBe("9:30 AM");
    expect(at.toLocaleDateString("en-CA", { timeZone: "America/New_York" })).toBe(day);
    expect(calls.kick).toBe(0); // later: the minute tick picks it up

    // A page opened before it was scheduled can't schedule it again.
    expect(await actions.scheduleNewsletterAction({ id, base, when: { kind: "now" } })).toMatchObject({ ok: false });

    expect(await actions.unscheduleNewsletterAction({ id })).toEqual({ ok: true });
    expect((await row(id)).status).toBe("draft");

    const fresh = (await row(id)).updated_at.toISOString();
    expect(await actions.scheduleNewsletterAction({ id, base: fresh, when: { kind: "now" } })).toEqual({ ok: true });
    expect((await row(id)).status).toBe("scheduled");
    expect(calls.kick).toBe(1); // now: nudged at once, not a minute later
  });

  it("send a test only to your own address, with your name and no unsubscribe link", async () => {
    const sent = await actions.sendNewsletterTestAction({ subject: DRAFT.subject, body: `${DRAFT.body}\n\n[Read more](https://spiralny.com/news/)` });
    expect(sent).toMatchObject({ ok: true, to: "tina@example.com" });
    const [m] = await db.query<{ id: string; to_address: string; purpose: string; subject: string; body_text: string; body_html: string; person_id: string | null; newsletter_id: string | null; from_name: string }>(
      "select id, to_address, purpose, subject, body_text, body_html, person_id, newsletter_id, from_name from spiral.messages where purpose = 'test' order by created_at desc limit 1",
    );
    expect(m).toMatchObject({ to_address: "tina@example.com", purpose: "test", subject: "Test: News for Tina", person_id: null, newsletter_id: null, from_name: "Spiral NY" });
    expect(m.body_text).toContain("Hi Tina,");
    expect(m.body_text).toContain(ADDRESS);
    expect(m.body_html).not.toMatch(/unsubscribe/i);
    expect(calls.sendNow).toEqual([m.id]);
    // Nothing went to a lead.
    expect(await db.query("select 1 from spiral.messages where to_address = 'jane@x.com'")).toEqual([]);

    // Words a newsletter can't use are refused before anything is queued.
    expect(await actions.sendNewsletterTestAction({ subject: "Hi", body: "From {{my_name}}" })).toMatchObject({ ok: false, error: expect.stringMatching(/can't use your name/) });
    expect(calls.sendNow).toHaveLength(1);
  });
});
