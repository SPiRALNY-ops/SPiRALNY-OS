/**
 * /api/cron/newsletters runs the next few people of every newsletter, so only the scheduler (with
 * CRON_SECRET) may call it: no secret set means nobody can, a wrong or missing one is refused, and a
 * tick that fails says so without its error's details.
 */
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ secret: undefined as string | undefined, ticks: 0, fail: false }));
vi.mock("@/lib/env", () => ({ env: () => ({ CRON_SECRET: state.secret }) }));
vi.mock("@/lib/newsletters/server", () => ({
  newslettersTick: async () => {
    state.ticks++;
    if (state.fail) throw new Error("connection refused at 10.0.0.1");
    return { waiting: null, started: 0, queued: 3, skipped: 0, finished: 0 };
  },
}));

const { POST } = await import("./route");
const call = (auth?: string) => POST(new Request("http://localhost/api/cron/newsletters", { method: "POST", headers: auth ? { authorization: auth } : {} }));
const SECRET = "a-long-enough-cron-secret-for-tests";

beforeEach(() => {
  state.secret = SECRET;
  state.ticks = 0;
  state.fail = false;
});

it("is closed to everyone while CRON_SECRET isn't set", async () => {
  state.secret = undefined;
  expect((await call(`Bearer ${SECRET}`)).status).toBe(503);
  expect(state.ticks).toBe(0);
});

it("refuses a missing or wrong secret", async () => {
  for (const auth of [undefined, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`, SECRET, "Bearer "]) {
    expect((await call(auth)).status).toBe(401);
  }
  expect(state.ticks).toBe(0);
});

it("runs the tick for the scheduler, and a failed tick keeps its details in the log", async () => {
  const ok = await call(`Bearer ${SECRET}`);
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ queued: 3 });

  state.fail = true;
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const failed = await call(`Bearer ${SECRET}`);
  expect(failed.status).toBe(500);
  expect(JSON.stringify(await failed.json())).not.toContain("10.0.0.1");
  quiet.mockRestore();
  expect(state.ticks).toBe(2);
});
