/**
 * Spiral NY's requests of 8 December 2026, checked against Spiral OS:
 *  - Quiet hours are 9 AM to 8 PM in the lead's own time zone. They were New York's for everyone,
 *    so a lead with a California number could get a text at 6 AM their time. Now the number's
 *    prefix says where they are (libphonenumber's table), and an area code that spans two zones
 *    waits until the window is open in both.
 *  - Every automated email carries Spiral NY's postal address (CAN-SPAM). Nothing stopped email, or
 *    an automation that emails, going On with the address empty. Now neither can, the address
 *    can't be emptied while they're On, and the switch-over checklist shows it.
 *  - A contact tagged "successful licensing asociation" is an agent in Signed. The import placed
 *    them there, but after the switch-over the tag only sent the welcome email. Now its automation
 *    moves the card to Signed first.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { DefinitionSchema, sendsEmail, type Step } from "@/lib/automations/definition";
import { dryRun } from "@/lib/automations/dry-run";
import { emailingAutomationsOn, postalAddressNeeded, processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { LIBRARY } from "@/lib/automations/library";
import { cutoverStages, type Signals } from "@/lib/cutover/status";
import { addTag, queueFromComposer } from "@/lib/leads/messaging";
import { decide, quietUntil, type GateInput } from "@/lib/messaging/gate";
import { theirZones, zonesForNumber } from "@/lib/messaging/phone-zones";
import { DEFAULT_SETTINGS, KEEP_POSTAL_ADDRESS, NO_POSTAL_ADDRESS, postalAddressProblem, writeSettings, type MessagingSettings } from "@/lib/messaging/settings";

const NY = "America/New_York";
const ME = "11111111-1111-4111-8111-111111111111";
const ADDRESS = "575 Fifth Ave, Floor 14, New York, NY 10017";
const QUIET = { start: 9, end: 20 };

let db: Db;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

const person = async (phone: string | null, stage = "new") => {
  const [{ id }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin, stage) values ('Jane Doe', $1, $2, 'website', $3) returning id",
    [`jane${Math.random().toString(36).slice(2, 8)}@example.com`, phone, stage],
  );
  return id;
};

describe("quiet hours in the lead's own time zone", () => {
  it("reads the time zone from the number's prefix, down to the exchange where an area code is split", () => {
    expect(zonesForNumber("+12125550123")).toEqual(["America/New_York"]);
    expect(zonesForNumber("+13105550123")).toEqual(["America/Los_Angeles"]);
    expect(zonesForNumber("+16025550123")).toEqual(["America/Phoenix"]); // Arizona keeps standard time
    expect(zonesForNumber("+12082010000")).toEqual(["America/Denver"]); // 208 (Idaho) by exchange
    expect(zonesForNumber("+12082150000")).toEqual(["America/Los_Angeles"]);
    expect(zonesForNumber("+12089990000")).toEqual(["America/Boise", "America/Los_Angeles"]);
    // Nothing to go on: Spiral NY's own time zone, as before.
    expect(zonesForNumber("+447700900123")).toEqual([]);
    expect(zonesForNumber(null)).toEqual([]);
    expect(theirZones(null, NY)).toEqual([NY]);
    expect(theirZones("+447700900123", NY)).toEqual([NY]);
  });

  it("waits for 9 AM where they are, and for the window to be open in every zone their number may be in", () => {
    // 9 AM in New York is 6 AM in Los Angeles: a California number waits until noon New York time.
    expect(quietUntil(new Date("2026-12-10T14:00:00Z"), QUIET, ["America/Los_Angeles"])?.toISOString()).toBe("2026-12-10T17:00:00.000Z");
    // 10:30 PM in New York is 7:30 PM in Los Angeles: still open there.
    expect(quietUntil(new Date("2026-12-11T03:30:00Z"), QUIET, ["America/Los_Angeles"])).toBeNull();
    // 9:30 AM Mountain is 8:30 AM Pacific: a number that could be either waits for 9 AM Pacific.
    expect(quietUntil(new Date("2026-12-10T16:30:00Z"), QUIET, ["America/Boise", "America/Los_Angeles"])?.toISOString()).toBe("2026-12-10T17:00:00.000Z");
    // One zone works as before.
    expect(quietUntil(new Date("2026-12-10T12:00:00Z"), QUIET, NY)?.toISOString()).toBe("2026-12-10T14:00:00.000Z");
    expect(quietUntil(new Date("2026-12-11T02:00:00Z"), QUIET, [NY])?.toISOString()).toBe("2026-12-11T14:00:00.000Z");
  });

  it("the send gate holds a text to a California number until it's 9 AM there; email and team alerts are unaffected", () => {
    const at10 = new Date("2026-12-10T15:00:00Z"); // 10 AM in New York, 7 AM in Los Angeles
    const base: GateInput = {
      channel: "sms",
      purpose: "conversation",
      to: "+13105550123",
      mode: "live",
      allowlisted: false,
      suppressed: null,
      personRemoved: false,
      quietPolicy: "defer",
      quietHours: QUIET,
      timeZone: NY,
      now: at10,
      maxLateAt: null,
      sentLast24h: 0,
      dailyCap: 1500,
    };
    expect(decide(base)).toEqual({ action: "defer", until: new Date("2026-12-10T17:00:00Z"), reason: "Waiting for quiet hours to end." });
    expect(decide({ ...base, quietPolicy: "skip" })).toMatchObject({ action: "cancel", code: "quiet_hours" });
    expect(decide({ ...base, to: "+19175550123" })).toEqual({ action: "send" });
    expect(decide({ ...base, channel: "email", to: "jane@x.com" })).toEqual({ action: "send" });
    expect(decide({ ...base, purpose: "alert" })).toEqual({ action: "send" });
  });

  it("the reply box says what time it is for them, and here when that's different", async () => {
    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" } });
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'owner@example.com', 'Marcel Bellucci', 'owner')", [ME]);
    const la = await person("3105550123");
    const ctx = { ceiling: { email: "live", sms: "live" } as const, connected: { email: true, sms: true }, timeZone: NY, now: new Date("2026-12-10T14:30:00Z"), mailSender: "info@spiralny.com" };
    const input = { id: la, channel: "sms" as const, subject: null, body: "Hi", templateId: null, replyToId: null, sendAt: null, sendDuringQuietHours: false };
    expect(await queueFromComposer(db, ME, input, ctx)).toMatchObject({
      ok: false,
      code: "quiet",
      error: "It's 6:30 AM for them (9:30 AM here). Texts usually wait until 9:00 AM (12:00 PM here).",
      quietUntil: "2026-12-10T17:00:00.000Z",
      quietLabel: expect.stringContaining("12:00 PM"),
    });
    // A New York number at 9:30 AM New York time goes straight away.
    const ny = await person("9175550123");
    expect(await queueFromComposer(db, ME, { ...input, id: ny }, ctx)).toMatchObject({ ok: true });
  });

  it("Try it holds a California lead's text until it's morning there", async () => {
    const la = await person("3105550123");
    const def = DefinitionSchema.parse({
      trigger: { event: "tag.added" },
      steps: [{ id: "t1", type: "text", body: "Hi {{first_name|there}}. Reply STOP to opt out.", maxLateMinutes: 1440, quietHours: "defer" }],
    });
    const r = await dryRun(db, def, la, { now: new Date("2026-12-10T15:00:00Z"), timeZone: NY, appUrl: null });
    if (!r.ok) throw new Error(r.error);
    const text = r.steps.find((s) => s.text.startsWith("Texts"))!;
    expect(text.at).toBe("2026-12-10T17:00:00.000Z");
    expect(text.text).toContain("held until the morning");
  });
});

describe("Spiral NY's postal address before anything emails for real", () => {
  const settings = (over: Partial<MessagingSettings> = {}): MessagingSettings => ({ ...DEFAULT_SETTINGS, ...over });

  it("email can't be switched On without it, and it can't be emptied while email or an emailing automation is On", () => {
    const live = { email: "live", sms: "outbox" } as const;
    expect(postalAddressProblem(settings({ modes: live }), settings(), 0)).toBe(NO_POSTAL_ADDRESS);
    expect(postalAddressProblem(settings({ modes: live, companyAddress: ADDRESS }), settings(), 0)).toBeNull();
    expect(postalAddressProblem(settings({ modes: live }), settings({ modes: live, companyAddress: ADDRESS }), 0)).toBe(KEEP_POSTAL_ADDRESS);
    expect(postalAddressProblem(settings(), settings({ companyAddress: ADDRESS }), 1)).toBe(KEEP_POSTAL_ADDRESS);
    expect(postalAddressProblem(settings(), settings({ companyAddress: ADDRESS }), 0)).toBeNull();
    // Unrelated changes (pausing, quiet hours) are never blocked by it.
    expect(postalAddressProblem(settings({ paused: true }), settings(), 0)).toBeNull();
  });

  it("an automation that emails can't go On without it; Test mode and automations without email can", async () => {
    await syncLibrary(db, LIBRARY);
    expect(await postalAddressNeeded(db, "signup_welcome")).toBe(NO_POSTAL_ADDRESS);
    expect(await emailingAutomationsOn(db)).toBe(0);
    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, companyAddress: ADDRESS });
    expect(await postalAddressNeeded(db, "signup_welcome")).toBeNull();
    await setMode(db, "signup_welcome", "on", ME);
    expect(await emailingAutomationsOn(db)).toBe(1);
    // An email only on one branch of an if still counts.
    const steps: Step[] = [{ id: "i", type: "if", when: { stageIs: ["new"] }, then: [{ id: "t", type: "task", title: "Call" }], else: [{ id: "e", type: "email", subject: "s", body: "b", maxLateMinutes: 60 }] }];
    expect(sendsEmail(steps)).toBe(true);
    expect(sendsEmail([{ id: "t", type: "task", title: "Call" }])).toBe(false);
  });

  it("the switch-over checklist shows it", async () => {
    const signals: Signals = {
      appUrl: null,
      mailbox: false,
      texts: false,
      calls: false,
      calendar: false,
      googleAccounts: false,
      wordpress: false,
      storage: null,
      zapier: false,
      modes: { email: "outbox", sms: "outbox" },
      production: false,
    };
    const item = async () => (await cutoverStages(db, signals, { ticks: {}, lastHighLevelMarketing: null }))[0].items.find((i) => i.id === "postal_address")!;
    expect(await item()).toMatchObject({ done: false, note: "Not added yet: Settings, Sending, Postal address." });
    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, companyAddress: ADDRESS });
    expect(await item()).toMatchObject({ done: true, note: `Now: ${ADDRESS}` });
  });
});

describe("the licensing association tag", () => {
  it("moves the card to Signed, then sends the welcome email", async () => {
    await syncLibrary(db, LIBRARY);
    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, companyAddress: ADDRESS });
    await setMode(db, "licensing_association_welcome", "on", ME);
    let clock = new Date(Date.now() + 1000);
    const deps: EngineDeps = { db, timeZone: NY, appUrl: "https://os.spiralny.com", encryptionKey: Buffer.alloc(32, 7), mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
    const id = await person("9175550123", "contacted");
    expect(await addTag(db, ME, { id, name: "Successful licensing asociation" })).toMatchObject({ ok: true });
    for (let i = 0; i < 10; i++) {
      clock = new Date(clock.getTime() + 60_000);
      const e = await processEvents(deps);
      const r = await runDue(deps, { budgetMs: 0 });
      if (!e.processed && !r.claimed) break;
    }
    expect(await db.query("select stage from spiral.people where id = $1", [id])).toEqual([{ stage: "signed" }]);
    const [line] = await db.query<{ data: { from: string; to: string; reason: string } }>("select data from spiral.lead_events where person_id = $1 and kind = 'stage'", [id]);
    expect(line.data).toMatchObject({ from: "contacted", to: "signed", reason: "automation" });
    expect(await db.query("select automation_step, channel from spiral.messages where person_id = $1", [id])).toEqual([{ automation_step: "associated", channel: "email" }]);
  });
});
