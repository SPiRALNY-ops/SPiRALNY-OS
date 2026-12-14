/**
 * What embedded Postgres can't show (it runs one transaction at a time): several servers sending
 * at once never send a message twice (FOR UPDATE SKIP LOCKED), two texts from a new number
 * arriving together make one lead (the advisory lock), two servers starting a HighLevel import
 * together start one (a unique index on running runs), three servers running automations at once
 * start each run once and take each step once, and the claims and locks added after the second
 * review (Zap deliveries, recordings, the form rate limit, the switch-over checklist) hold. Runs only against a real, throwaway Postgres:
 *
 *   TEST_DATABASE_URL=postgres://localhost:5499/spiral_test npm test
 *
 * The database name must contain "spiral_test": the test drops and rebuilds the spiral schema.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPostgres } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { emit } from "@/lib/automations/events";
import { storeRecordings } from "@/lib/calls/recordings";
import { dialEnded, recordingReady, startInboundCall } from "@/lib/calls/store";
import { applyZapierContact, readZapierContact } from "@/lib/cutover/zapier";
import { readCutover, updateCutover } from "@/lib/cutover/status";
import { allowTry } from "@/lib/forms/security";
import { startRun } from "@/lib/highlevel/run";
import { processNewsletters, type NewsletterDeps } from "@/lib/newsletters/engine";
import { createNewsletter, newsletterById, saveNewsletter, scheduleNewsletter } from "@/lib/newsletters/store";
import type { Storage } from "@/lib/storage";
import { receiveSms } from "./inbound";
import { dispatch, queueMessage, type DispatchDeps } from "./outbox";
import type { EmailProvider, OutgoingEmail } from "./providers";
import { DEFAULT_SETTINGS, writeSettings } from "./settings";

const url = process.env.TEST_DATABASE_URL;
const safe = Boolean(url && /spiral_test/.test(new URL(url).pathname));

describe.skipIf(!safe)("on a real Postgres", () => {
  let a: Db;
  let b: Db;
  let c: Db;
  beforeAll(async () => {
    a = openPostgres(url!);
    b = openPostgres(url!);
    c = openPostgres(url!);
    await a.exec("drop schema if exists spiral cascade");
    await runMigrations(a, { local: true });
    await writeSettings(a, null, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" } });
  });
  afterAll(async () => {
    await Promise.all([a?.close(), b?.close(), c?.close()]);
  });

  it("three servers sending at once send each message exactly once", async () => {
    const [p] = await a.query<{ id: string }>("insert into spiral.people (email, origin) values ('race@x.com', 'website') returning id");
    for (let i = 0; i < 40; i++) {
      await queueMessage(a, {
        personId: p.id,
        channel: "email",
        purpose: "automated",
        to: "race@x.com",
        fromAddress: "info@spiralny.com",
        subject: `#${i}`,
        bodyText: "x",
        senderId: null,
        sendAfter: new Date(Date.now() - 1000),
      });
    }
    const sent: { server: string; rfc: string }[] = [];
    const provider = (server: string): EmailProvider => ({
      address: "info@spiralny.com",
      async send(m: OutgoingEmail) {
        await new Promise((r) => setTimeout(r, 15));
        sent.push({ server, rfc: m.rfcMessageId });
        return { providerId: `${server}-${sent.length}`, threadKey: null };
      },
      async findSent() {
        return null;
      },
    });
    const deps = (db: Db, server: string): DispatchDeps => ({
      db,
      providers: { email: provider(server), sms: null },
      ceiling: { email: "live", sms: "live" },
      timeZone: "America/New_York",
      appUrl: null,
      encryptionKey: null,
    });
    await Promise.all([dispatch(deps(a, "a"), { batch: 4 }), dispatch(deps(b, "b"), { batch: 4 }), dispatch(deps(c, "c"), { batch: 4 })]);
    expect(sent).toHaveLength(40);
    expect(new Set(sent.map((s) => s.rfc)).size).toBe(40);
    expect(new Set(sent.map((s) => s.server)).size).toBeGreaterThan(1); // the work really was shared
    expect(await a.query("select status, count(*)::int as n from spiral.messages group by status")).toEqual([{ status: "sent", n: 40 }]);
  });

  it("two texts from a new number arriving together make one lead", async () => {
    const text = (sid: string) => ({ sid, from: "+19175550177", to: "+16465510590", body: "Hi", media: [], optOutType: null });
    const results = await Promise.all([receiveSms(b, text("SMrace1"), { appUrl: null }), receiveSms(c, text("SMrace2"), { appUrl: null })]);
    expect(results.map((r) => r.status)).toEqual(["stored", "stored"]);
    expect(await a.query("select count(*)::int as n from spiral.people where phone = '9175550177'")).toEqual([{ n: 1 }]);
    expect(results[0].personId).toBe(results[1].personId);
  });

  it("two servers starting a HighLevel import at once start one", async () => {
    const results = await Promise.all([startRun(a, "preview", null), startRun(b, "preview", null), startRun(c, "preview", null)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => (r.ok ? "" : r.error))).toEqual([
      "HighLevel is being read right now. Wait for it to finish.",
      "HighLevel is being read right now. Wait for it to finish.",
    ]);
    expect(await a.query("select count(*)::int as n from spiral.highlevel_runs where status = 'running'")).toEqual([{ n: 1 }]);
  });

  it("the same webhook delivered twice at once is stored once", async () => {
    const text = { sid: "SMtwice", from: "+19175550166", to: "+16465510590", body: "Hi", media: [], optOutType: null };
    const results = await Promise.all([receiveSms(b, text, { appUrl: null }), receiveSms(c, text, { appUrl: null })]);
    expect(results.map((r) => r.status).sort()).toEqual(["duplicate", "stored"]);
    expect(await a.query("select count(*)::int as n from spiral.messages where provider_id = 'SMtwice'")).toEqual([{ n: 1 }]);
  });

  it("three servers running automations at once start each run once and send each step once", async () => {
    await syncLibrary(a, [
      {
        key: "race",
        name: "Race",
        description: "A test automation.",
        definition: {
          trigger: { event: "tag.added", match: { tag: "race" } },
          exits: [],
          oncePerPerson: true,
          steps: [
            { id: "hello", type: "email", subject: "Hello", body: "Hi {{first_name|there}}", maxLateMinutes: 60 },
            { id: "tag", type: "add_tag", tag: "raced" },
          ],
        },
      },
    ]);
    await setMode(a, "race", "on", null);
    const people: string[] = [];
    for (let i = 0; i < 30; i++) {
      const [p] = await a.query<{ id: string }>("insert into spiral.people (email, origin) values ($1, 'manual') returning id", [`auto${i}@x.com`]);
      people.push(p.id);
      await a.transaction((tx) => emit(tx, { type: "tag.added", personId: p.id, data: { tag: "race" } }));
      // The same event twice: still one run.
      if (i % 5 === 0) await a.transaction((tx) => emit(tx, { type: "tag.added", personId: p.id, data: { tag: "race" } }));
    }
    const deps = (db: Db): EngineDeps => ({ db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false });
    // Events: one server at a time (the others find the lease taken and come back next tick).
    for (let round = 0; round < 5; round++) await Promise.all([processEvents(deps(a)), processEvents(deps(b)), processEvents(deps(c))]);
    expect(await a.query("select count(*)::int as n from spiral.automation_events where processed_at is null")).toEqual([{ n: 0 }]);
    expect(await a.query("select count(*)::int as n from spiral.automation_runs")).toEqual([{ n: 30 }]);
    // Steps: all three at once, each claiming its own runs.
    const done = await Promise.all([runDue(deps(a), { batch: 4 }), runDue(deps(b), { batch: 4 }), runDue(deps(c), { batch: 4 })]);
    expect(done.reduce((n, r) => n + r.sent, 0)).toBe(30);
    expect(done.filter((r) => r.claimed > 0).length).toBeGreaterThan(1);
    expect(
      await a.query("select count(*)::int as n from spiral.messages where subject = 'Hello' group by person_id having count(*) <> 1"),
    ).toEqual([]);
    expect(await a.query("select count(*)::int as n from spiral.messages where subject = 'Hello'")).toEqual([{ n: 30 }]);
    expect(await a.query("select count(*)::int as n from spiral.automation_run_log where kind = 'sent'")).toEqual([{ n: 30 }]);
    expect(await a.query("select count(*)::int as n from spiral.automation_runs where status = 'done'")).toEqual([{ n: 30 }]);
  });
  it("two Zap deliveries at once for a new phone-only contact make one person", async () => {
    const z = readZapierContact({ phone: "(917) 555-0142", name: "Phone Only" });
    if ("error" in z) throw new Error(z.error);
    await Promise.all([applyZapierContact(a, z), applyZapierContact(b, z), applyZapierContact(c, z)]);
    expect(await a.query("select count(*)::int as n from spiral.people where phone = '9175550142'")).toEqual([{ n: 1 }]);
  });

  it("a recording kept by two servers at once is kept once", async () => {
    const call = await startInboundCall(a, { callSid: `CA${"7".repeat(32)}`, from: "+19175550177", to: "+16465510590" });
    await dialEnded(a, call.messageId, { status: "completed", duration: "60" });
    await recordingReady(a, { messageId: call.messageId, recordingSid: `RE${"7".repeat(32)}`, kind: "call", status: "completed", duration: "60" });
    const files = new Map<string, Uint8Array>();
    const storage: Storage = { kind: "local", put: async (k, x) => void files.set(k, x), get: async (k) => (files.get(k) as Uint8Array<ArrayBuffer>) ?? null, remove: async (k) => void files.delete(k) };
    const fetchFn = (async (_u: string, init: RequestInit = {}) => {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      await new Promise((r) => setTimeout(r, 40));
      return new Response(Uint8Array.from([0xff, 0xfb, 1, 2]), { headers: { "content-type": "audio/mpeg" } });
    }) as typeof fetch;
    const voice = { accountSid: "AC1", apiKeySid: "SK1", apiKeySecret: "s", number: "+16465510590" };
    await Promise.all([a, b, c].map((db) => storeRecordings({ db, storage, fetch: fetchFn, voice })));
    expect(await a.query("select count(*)::int as n from spiral.message_attachments where message_id = $1", [call.messageId])).toEqual([{ n: 1 }]);
    expect(files.size).toBe(1);
  });
  it("two people ticking different switch-over steps at the same moment both keep their tick", async () => {
    const tick = (db: Db, id: string) => updateCutover(db, "00000000-0000-4000-8000-000000000000", (s) => ({ ...s, ticks: { ...s.ticks, [id]: { at: new Date().toISOString(), by: id } } }));
    await Promise.all([tick(a, "zaps_repointed"), tick(b, "hl_email_paused"), tick(c, "wpforms_emails")]);
    expect(Object.keys((await readCutover(a)).ticks).sort()).toEqual(["hl_email_paused", "wpforms_emails", "zaps_repointed"]);
  });

  it("twenty form tries at the same moment from one address: never more than five pass", async () => {
    const key = Buffer.alloc(32, 9);
    const now = new Date();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => allowTry([a, b, c][i % 3], "203.0.113.50", key, now)));
    expect(results.filter(Boolean).length).toBeLessThanOrEqual(5);
  });

  it("three servers sending one newsletter at once email each person once, 10 a minute", async () => {
    await writeSettings(a, null, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" }, companyAddress: "123 Main St, New York, NY" });
    for (let i = 0; i < 25; i++)
      await a.query("insert into spiral.people (full_name, email, origin, stage) values ($1, $2, 'website', 'signed')", [`News ${i}`, `news${i}@x.com`]);
    const c0 = await createNewsletter(a, "00000000-0000-4000-8000-000000000000", "Race");
    if (!c0.ok) throw new Error(c0.error);
    const saved = await saveNewsletter(a, "00000000-0000-4000-8000-000000000000", c0.id, (await newsletterById(a, c0.id))!.updatedAt, {
      name: "Race",
      subject: "Hello",
      body: "Hi {{first_name|there}}",
      audience: { stages: ["signed"], tags: [] },
    });
    if (!saved.ok) throw new Error(saved.error);
    let now = new Date();
    const r = await scheduleNewsletter(a, "00000000-0000-4000-8000-000000000000", c0.id, saved.updatedAt, now, now);
    if (!r.ok) throw new Error(r.error);
    const deps = (db: Db): NewsletterDeps => ({
      db,
      ceiling: { email: "live", sms: "live" },
      appUrl: "https://os.spiralny.com",
      encryptionKey: Buffer.alloc(32, 3),
      mailFrom: "info@spiralny.com",
      mailboxConnected: true,
      now: () => now,
    });
    const queuedNow = async () => (await a.query<{ n: number }>("select count(*)::int as n from spiral.messages where newsletter_id = $1", [c0.id]))[0].n;
    await Promise.all([a, b, c].map((db) => processNewsletters(deps(db))));
    expect(await queuedNow()).toBe(10);
    now = new Date(now.getTime() + 60_000);
    await Promise.all([a, b, c].map((db) => processNewsletters(deps(db))));
    expect(await queuedNow()).toBe(20);
    now = new Date(now.getTime() + 60_000);
    await Promise.all([a, b, c].map((db) => processNewsletters(deps(db))));
    expect(await queuedNow()).toBe(25);
    expect(await a.query("select count(distinct to_address)::int as n from spiral.messages where newsletter_id = $1", [c0.id])).toEqual([{ n: 25 }]);
    expect((await newsletterById(a, c0.id))!.status).toBe("sent");
  });
});
