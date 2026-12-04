/**
 * Settings → Sending, as the page uses it: Off/Test/On and Pause save at once on their own; "Save
 * changes" saves the rules (quiet hours, cap, address, test list). The page sends saveSending the
 * modes and pause it was rendered with, so a page opened before someone paused (or switched a
 * channel to Test) undoes that when its rules are saved. Correct behaviour: saving the rules never
 * changes the switches.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";

const store = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/lib/db", () => ({ getDb: async () => store.db }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111", role: "owner", email: "m@spiralny.com", name: "Marcel" }),
  canSee: () => true,
}));

const actions = await import("@/app/(os)/settings/actions");
const { readSettings } = await import("@/lib/messaging/settings");

let db: Db;
beforeAll(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  store.db = db;
});
afterAll(async () => db.close());

it("saving the rules from a page opened earlier never un-pauses sending or raises a channel", async () => {
  // Marcel's Sending page, opened in the morning: email in Test, nothing paused.
  expect(await actions.setSendingMode({ channel: "email", mode: "allowlist" })).toEqual({ ok: true });
  const pageProps = await readSettings(db);
  expect(pageProps.paused).toBe(false);

  // Later, in another tab (or by OpsLabs): something is wrong, so all sending is paused and email is switched Off.
  expect(await actions.setSendingPaused({ paused: true })).toEqual({ ok: true });
  expect(await actions.setSendingMode({ channel: "email", mode: "outbox" })).toEqual({ ok: true });

  // Marcel, still on the morning's page, changes the daily cap and presses "Save changes".
  // This is exactly what sending-section.tsx sends: settings.modes and paused from its props.
  const r = await actions.saveSending({
    modes: pageProps.modes,
    paused: pageProps.paused,
    quietStart: pageProps.quietHours.start,
    quietEnd: pageProps.quietHours.end,
    emailDailyCap: "300",
    companyAddress: pageProps.companyAddress,
    testAddresses: "",
  });
  expect(r).toEqual({ ok: true });

  const now = await readSettings(db);
  expect(now.emailDailyCap).toBe(300);
  expect(now.paused).toBe(true);
  expect(now.modes.email).toBe("outbox");
});
