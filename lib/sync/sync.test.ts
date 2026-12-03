/**
 * End to end on embedded Postgres: every API answers from fixtures shaped like
 * the official response schemas, the sync writes the tables, and the Analytics
 * tab switches from sample to real numbers.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAnalytics } from "@/lib/analytics/build";
import { parseKey } from "@/lib/crypto";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { getGoogleConnection, saveGoogleConnection } from "@/lib/sources/google-account";
import { ALL_GOOGLE_SCOPES } from "@/lib/sources/google-oauth";
import type { Fetch } from "@/lib/sources/http";
import { ABANDONED_HTML, COMPLETE_TEXT, LEAD_SHEET_TABS_FIXTURE } from "@/test/fixtures";
import { DATA_VERSION_SQL } from "@/lib/analytics/index";
import { updateField } from "@/lib/leads/mutations";
import { UpdateField } from "@/lib/leads/schemas";
import { checkForms, runSync } from "./index";
import { acquireLease, readMarker, releaseLease } from "./lease";
import type { SyncConfig } from "./types";

const TODAY = "2026-11-20";
const TZ = "America/New_York";
const HEX_KEY = randomBytes(32).toString("hex");

const CONFIG: SyncConfig = {
  timezone: TZ,
  encryptionKey: HEX_KEY,
  google: { clientId: "cid", clientSecret: "secret" },
  ga4PropertyId: "123456",
  gscSiteUrl: "sc-domain:spiralny.com",
  leadSheetId: "sheet-1",
  gmailQuery: 'subject:"Spiral OS entry"',
  instantlyApiKey: "inst-key",
};

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const at = (iso: string) => String(Date.parse(iso));

/** What Gmail puts on a notification that really came from Spiral NY's website. */
const FROM_SITE = [
  {
    name: "Authentication-Results",
    value:
      "mx.google.com;\r\n       dkim=pass header.i=@spiralny.com header.s=google header.b=AbCd;\r\n       spf=pass (google.com: domain of wordpress@spiralny.com designates 209.85.220.41 as permitted sender) smtp.mailfrom=wordpress@spiralny.com;\r\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=spiralny.com",
  },
  { name: "From", value: "SPiRALNY <wordpress@spiralny.com>" },
];
/** Someone else's email made to look like one: Gmail's own verdict fails; their forged one is lower down. */
const SPOOFED = [
  { name: "Authentication-Results", value: "mx.google.com; spf=softfail smtp.mailfrom=x@mailer.example; dmarc=fail (p=NONE) header.from=spiralny.com" },
  { name: "From", value: "SPiRALNY <wordpress@spiralny.com>" },
  { name: "Authentication-Results", value: "mx.google.com; dmarc=pass header.from=spiralny.com" },
];

/** Gmail messages keyed by id. */
const MESSAGES: Record<string, object> = {
  m1: {
    id: "m1",
    internalDate: at("2026-11-10T15:00:00Z"),
    payload: {
      mimeType: "multipart/alternative",
      headers: [...FROM_SITE, { name: "Subject", value: "Spiral OS entry: complete" }],
      parts: [{ mimeType: "text/plain", body: { data: b64(COMPLETE_TEXT) } }],
    },
  },
  m2: {
    id: "m2",
    internalDate: at("2026-11-12T18:30:00Z"),
    payload: {
      mimeType: "text/html",
      headers: [...FROM_SITE, { name: "Subject", value: "Spiral OS entry: abandoned" }],
      body: { data: b64(ABANDONED_HTML) },
    },
  },
  m5: {
    id: "m5",
    internalDate: at("2026-11-14T10:00:00Z"),
    payload: {
      mimeType: "text/plain",
      headers: [...FROM_SITE, { name: "Subject", value: "Spiral OS entry: abandoned" }],
      body: { data: b64(COMPLETE_TEXT.replace("Type: complete", "Type: abandoned").replace("jane@example.com", "test@outreachify.io")) },
    },
  },
  // A new lead who arrives between daily syncs (the every-minute forms check).
  m6: {
    id: "m6",
    internalDate: at("2026-11-19T16:00:00Z"),
    payload: {
      mimeType: "text/plain",
      headers: [...FROM_SITE, { name: "Subject", value: "Spiral OS entry: abandoned" }],
      body: { data: b64(COMPLETE_TEXT.replace("Type: complete", "Type: abandoned").replace("jane@example.com", "nia@example.com")) },
    },
  },
  // Forged: a "complete" sign-up for Bob (a real lead) and a stranger, from someone else's server.
  m7: {
    id: "m7",
    internalDate: at("2026-11-19T17:00:00Z"),
    payload: {
      mimeType: "text/plain",
      headers: [...SPOOFED, { name: "Subject", value: "Spiral OS entry: complete" }],
      body: { data: b64(COMPLETE_TEXT.replace("jane@example.com", "bob@example.com")) },
    },
  },
  m8: {
    id: "m8",
    internalDate: at("2026-11-19T17:05:00Z"),
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "From", value: "wordpress@spiralny.com" }, { name: "Subject", value: "Spiral OS entry: abandoned" }],
      body: { data: b64(COMPLETE_TEXT.replace("Type: complete", "Type: abandoned").replace("jane@example.com", "eve@example.com")) },
    },
  },
  m3: {
    id: "m3",
    internalDate: at("2026-11-13T10:00:00Z"),
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "Subject", value: "Re: Spiral OS entry: complete" }],
      body: { data: b64("Thanks!\n\n> Spiral OS entry\n> Form ID: 23785") },
    },
  },
};

type World = { gmailIds: string[]; tokenStatus: number; calls: string[] };

function fakeApis(world: World): Fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? init.body : "";
    world.calls.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

    if (url.href === "https://oauth2.googleapis.com/token") {
      return world.tokenStatus === 200
        ? json({ access_token: "ya29.test", expires_in: 3599, token_type: "Bearer" })
        : json({ error: "invalid_grant" }, world.tokenStatus);
    }
    if (url.pathname === "/gmail/v1/users/me/messages") return json({ messages: world.gmailIds.map((id) => ({ id })) });
    if (url.href === "https://sheets.googleapis.com/v4/spreadsheets/sheet-1?fields=sheets.properties.title") {
      // The real sheet also has prospect lists; they must not be read.
      return json({ sheets: [...Object.keys(LEAD_SHEET_TABS_FIXTURE), "BROKER LEADS"].map((title) => ({ properties: { title } })) });
    }
    if (url.pathname === "/v4/spreadsheets/sheet-1/values:batchGet") {
      const titles = url.searchParams.getAll("ranges").map((r) => r.slice(1, -1).replaceAll("''", "'"));
      expect(titles).not.toContain("BROKER LEADS");
      return json({ valueRanges: titles.map((t) => ({ values: LEAD_SHEET_TABS_FIXTURE[t] })) });
    }
    if (url.pathname.startsWith("/gmail/v1/users/me/messages/")) {
      return json(MESSAGES[decodeURIComponent(url.pathname.split("/").pop()!)]);
    }
    if (url.hostname === "searchconsole.googleapis.com") {
      const q = JSON.parse(body);
      const inRange = (d: string) => d >= q.startDate && d <= q.endDate;
      // Property totals (date only) are a little lower than the page sums, as in real Search Console data.
      if (q.dimensions.length === 1) {
        const site = [
          { keys: ["2026-11-10"], clicks: 4, impressions: 100, ctr: 0.04, position: 6.1 },
          { keys: ["2026-11-11"], clicks: 3, impressions: 55, ctr: 0.05, position: 3.0 },
        ];
        return json({ rows: site.filter((r) => inRange(r.keys[0])) });
      }
      const rows =
        q.dimensions.length === 3
          ? [
              { keys: ["2026-11-10", "100 commission brokerage nyc", "https://spiralny.com/brooklyn-100-commission-brokerage/"], clicks: 4, impressions: 90, ctr: 0.04, position: 6.2 },
              { keys: ["2026-11-11", "park my real estate license ny", "https://spiralny.com/park-your-license/"], clicks: 2, impressions: 40, ctr: 0.05, position: 3.1 },
            ]
          : [
              { keys: ["2026-11-10", "https://spiralny.com/brooklyn-100-commission-brokerage/"], clicks: 5, impressions: 120, ctr: 0.04, position: 6.0 },
              { keys: ["2026-11-11", "https://spiralny.com/park-your-license/"], clicks: 3, impressions: 60, ctr: 0.05, position: 3.0 },
            ];
      return json({ rows: rows.filter((r) => inRange(r.keys[0])) });
    }
    if (url.hostname === "analyticsdata.googleapis.com" && JSON.parse(body).dimensions.length === 1) {
      // The property's own totals: estimated once, so not quite the sum of the breakdown rows (30 + 12).
      return json({ rows: [["20261110", 29], ["20261111", 12]].map(([d, n]) => ({ dimensionValues: [{ value: d }], metricValues: [n, n, n].map((v) => ({ value: String(v) })) })), rowCount: 2 });
    }
    if (url.hostname === "analyticsdata.googleapis.com") {
      const row = (date: string, page: string, sessions: number) => ({
        dimensionValues: [date, page, "Organic Search", "google", "organic", "desktop"].map((value) => ({ value })),
        metricValues: [sessions, sessions - 1, sessions].map((v) => ({ value: String(v) })),
      });
      return json({ rows: [row("20261110", "/brooklyn-100-commission-brokerage/", 30), row("20261111", "/park-your-license/", 12)], rowCount: 2 });
    }
    if (url.href.startsWith("https://api.instantly.ai/api/v2/campaigns?")) {
      return json({
        items: [
          { id: "camp-1", name: "NYC agents — 100% split", status: 1, timestamp_created: "2026-10-01T12:00:00.000Z" },
          { id: "camp-2", name: "Draft idea", status: 0, timestamp_created: "2026-11-01T12:00:00.000Z" },
        ],
      });
    }
    if (url.pathname === "/api/v2/campaigns/analytics/overview") {
      return json({ emails_sent_count: 410, contacted_count: 380, new_leads_contacted_count: 150, reply_count_unique: 9, total_interested: 2, total_meeting_booked: 0, total_closed: 0, bounced_count: 11, unsubscribed_count: 1, reply_count_automatic_unique: 3 });
    }
    if (url.pathname === "/api/v2/campaigns/analytics/steps") {
      expect(url.searchParams.get("campaign_id")).toBe("camp-1");
      // As Instantly really sends them: step and variant as text, sometimes the text "null".
      return json([
        { step: null, variant: null, sent: 0, unique_replies: 0, unique_opportunities: 0 },
        { step: "null", variant: null, sent: 0, unique_replies: 0, unique_opportunities: 0 },
        { step: "0", variant: "0", sent: 250, unique_replies: 3, unique_opportunities: 1 },
        { step: "1", variant: "0", sent: 100, unique_replies: 4, unique_opportunities: 1 },
        { step: "1", variant: "1", sent: 60, unique_replies: 2, unique_opportunities: 0 },
      ]);
    }
    if (url.pathname === "/api/v2/campaigns/analytics") {
      // Instantly's own totals. Deliberately not the sum of the daily rows (10 replies, 3 opportunities):
      // a lead who replied on two days counts once here, and one opportunity was later removed.
      expect(url.searchParams.get("exclude_total_leads_count")).toBe("true");
      return json([
        { campaign_id: "camp-1", campaign_name: "NYC agents — 100% split", emails_sent_count: 410, reply_count_unique: 9, total_opportunities: 2 },
        { campaign_id: "camp-2", campaign_name: "Draft idea", emails_sent_count: 0, reply_count_unique: 0, total_opportunities: 0 },
      ]);
    }
    if (url.pathname === "/api/v2/campaigns/analytics/daily") {
      expect(url.searchParams.get("campaign_id")).toBe("camp-1");
      return json([
        { date: "2026-11-09", sent: 200, contacted: 180, unique_opened: 60, unique_replies: 6, unique_opportunities: 2 },
        { date: "2026-11-10", sent: 210, contacted: 190, unique_opened: 55, unique_replies: 4, unique_opportunities: 1 },
      ]);
    }
    if (url.pathname === "/api/v2/leads/list") {
      const { contacts } = JSON.parse(body) as { contacts: string[] };
      const lead = (id: string, email: string, created: string, lastContact: string) => ({
        id,
        email,
        campaign: "camp-1",
        status: 1,
        lt_interest_status: 1,
        timestamp_created: created,
        timestamp_last_contact: lastContact,
        timestamp_last_reply: null,
      });
      const known = [
        { ...lead("lead-1", "jane@example.com", "2026-11-01T09:00:00.000Z", "2026-11-02T14:00:00.000Z"), timestamp_last_reply: "2026-11-03T16:00:00.000Z" },
        // Sam reached the SIGNED! tab on Nov 14 after being emailed by this campaign: cold email.
        lead("lead-2", "sam@example.com", "2026-11-05T09:00:00.000Z", "2026-11-06T14:00:00.000Z"),
        // Pat came from Google (the sheet says so) and was added to the campaign too: stays Google.
        lead("lead-3", "pat@example.com", "2026-11-01T09:00:00.000Z", "2026-11-02T14:00:00.000Z"),
      ];
      return json({ items: known.filter((l) => contacts.includes(l.email)) });
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };
}

describe("daily sync", () => {
  let db: Db;
  let world: World;

  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    world = { gmailIds: ["m1", "m2", "m3", "m5"], tokenStatus: 200, calls: [] };
  });
  afterEach(async () => db.close());

  const connectGoogle = () =>
    saveGoogleConnection(db, parseKey(HEX_KEY), {
      accountEmail: "google@opslabs.example",
      refreshToken: "1//test-refresh",
      scopes: ALL_GOOGLE_SCOPES,
      connectedBy: "dev@localhost",
    });
  const sync = () => runSync({ db, fetch: fakeApis(world), today: TODAY, config: CONFIG });

  it("reports what is missing and writes nothing when nothing is connected", async () => {
    const results = await runSync({ db, fetch: fakeApis(world), today: TODAY, config: { ...CONFIG, instantlyApiKey: undefined } });
    expect(results.map((r) => [r.source, r.status])).toEqual([
      ["forms", "not-ready"],
      ["lead_sheet", "not-ready"],
      ["instantly", "not-ready"],
      ["gsc", "not-ready"],
      ["ga4", "not-ready"],
    ]);
    expect(results[0].message).toMatch(/Google isn't connected/);
    expect(await db.query("select * from spiral.sync_runs")).toHaveLength(0);
    expect(world.calls).toHaveLength(0);
  });

  it("fills every table and switches Analytics to real numbers", async () => {
    await connectGoogle();
    const results = await sync();
    expect(results.map((r) => [r.source, r.status])).toEqual([
      ["forms", "success"],
      ["lead_sheet", "success"],
      ["instantly", "success"],
      ["gsc", "success"],
      ["ga4", "success"],
    ]);

    // Form entries: two parsed, the reply ignored, our own test (an outreachify.io address) skipped.
    expect(results[0].message).toMatch(/1 OpsLabs test entry was skipped/);
    const entries = await db.query<{ entry_type: string; email: string; amount_cents: number | null }>(
      "select entry_type, email, amount_cents from spiral.form_entries order by received_at",
    );
    expect(entries).toEqual([
      { entry_type: "complete", email: "jane@example.com", amount_cents: 49816 },
      { entry_type: "abandoned", email: "bob@example.com", amount_cents: null },
    ]);
    const people = await db.query<{ email: string; stage: string; source: string; source_detail: string | null }>(
      "select email, stage, source, source_detail from spiral.people order by email",
    );
    expect(people).toEqual([
      { email: "bob@example.com", stage: "new", source: "website", source_detail: null },
      // Jane filled the form and is on the SIGNED! tab: one person. She was added to an
      // Instantly campaign and emailed before her first form entry, so she is cold email.
      { email: "jane@example.com", stage: "signed", source: "cold_email", source_detail: "NYC agents — 100% split" },
      { email: "lee@example.com", stage: "new", source: "cold_email", source_detail: "Lead sheet: Instantly" },
      { email: "pat@example.com", stage: "new", source: "google", source_detail: "Lead sheet: FWD/FRESH" },
      // Sam came in through the lead sheet with no source; Instantly emailed Sam first, so cold email.
      // Sam's on SIGNED!, but the sheet no longer moves cards in Leads (Analytics still counts the sign-up).
      { email: "sam@example.com", stage: "new", source: "cold_email", source_detail: "NYC agents — 100% split" },
    ]);
    // The undated row is kept but counts nowhere; the empty row is dropped.
    expect(await db.query("select * from spiral.lead_sheet_rows")).toHaveLength(5);

    // Search Console backfill covers ~16 months in 30-day chunks, two queries per chunk.
    const gscCalls = world.calls.filter((c) => c.includes("searchconsole")).length;
    expect(gscCalls).toBe(3 * Math.ceil(487 / 30));
    expect(await db.query("select * from spiral.gsc_daily")).toHaveLength(2);

    const view = await buildAnalytics(db, "28d", TODAY, TZ);
    expect(view.sources.every((s) => s.origin === "real")).toBe(true);
    const kpi = Object.fromEntries(view.kpis.map((k) => [k.key, [k.value, k.origin]]));
    expect(kpi).toEqual({
      leads: [5, "real"], // Jane (form + sheet, once), Bob (form), Sam, Pat, Lee (sheet)
      signups: [2, "real"], // Jane, Sam
      unfinished: [1, "real"], // forms only: Bob
      visits: [41, "real"], // Google Analytics' own total, not 30 + 12 from the breakdown
      googleClicks: [7, "real"], // Search Console's property total, not 5 + 3 from the pages
      replies: [9, "real"], // Instantly's own total, not the 10 from adding up days
    });
    const leadTotals = view.leadsBySource.buckets.reduce(
      (t, b) => ({ google: t.google + b.google, cold: t.cold + b.cold_email, unknown: t.unknown + b.unknown }),
      { google: 0, cold: 0, unknown: 0 },
    );
    expect(leadTotals).toEqual({ google: 1, cold: 3, unknown: 1 });
    const brooklyn = view.pages.rows.find((r) => r.path === "/brooklyn-100-commission-brokerage/");
    expect(brooklyn).toMatchObject({ visits: 30, googleClicks: 5, leads: 1, signups: 1 });
    // Cold email funnel from Instantly's overview; meetings and won hidden while unused.
    expect(view.coldEmail.funnel.map((f) => [f.key, f.value])).toEqual([["sent", 410], ["replied", 9], ["interested", 2]]);
    expect(view.coldEmail.health).toEqual({ sent: 410, newContacted: 150, bounced: 11, autoReplies: 3 });
    // Each email of the sequence, A/B versions folded into their email; rows Instantly couldn't place are dropped.
    expect(view.coldEmail.steps).toEqual([
      { step: 0, variant: 0, sent: 250, replies: 3, opportunities: 1 },
      { step: 1, variant: 0, sent: 160, replies: 6, opportunities: 1 },
    ]);

    // Search mix and page groups come from the stored Search Console rows.
    const groups = Object.fromEntries(view.searches.groups.map((g) => [g.key, g.clicks]));
    expect(groups).toEqual({ brand: 0, recruiting: 6, other: 0 }); // "park my real estate license ny" is a licence search
    expect(view.searches.totals).toMatchObject({ clicks: 7, impressions: 155 });
    expect(view.pages.groups.find((g) => g.key === "recruiting")?.clicks).toBe(8); // both fixture pages are recruiting pages

    // Plans: Jane joined on 100% (form) and the sheet; Sam on Park Your License.
    const joined = Object.fromEntries(view.plans.joined.map((r) => [r.key, r.value]));
    expect(joined).toMatchObject({ "100%": 1, "Park Your License": 1 });

    // Data only goes back to early November here, so nothing is compared with the period before.
    expect(view.kpis.every((k) => k.previous === null)).toBe(true);
    // ...and each number says the day it starts counting from, since that falls inside the 28 days.
    expect(view.kpis.every((k) => Boolean(k.since && k.since > view.range.start && k.since <= view.range.end))).toBe(true);
    expect(view.searches.previous).toBeNull();

    // Jane and Sam are this campaign's leads and sign-ups. Pat is on its list but came from Google,
    // and Lee is cold email from the sheet's Instantly tab with no campaign: neither counts here.
    expect(view.coldEmail.rows).toEqual([
      expect.objectContaining({ id: "camp-1", sent: 410, replies: 9, interested: 2, contacted: 0, bounced: 0, leads: 2, signups: 2 }),
    ]);
  });

  it("is safe to run again: no duplicates, recent days re-read", async () => {
    await connectGoogle();
    await sync();
    world.calls = [];
    await sync();
    expect(await db.query("select * from spiral.form_entries")).toHaveLength(2);
    expect(await db.query("select * from spiral.lead_sheet_rows")).toHaveLength(5);
    expect(await db.query("select * from spiral.people")).toHaveLength(5);
    expect(await db.query("select * from spiral.instantly_campaign_daily")).toHaveLength(2);
    expect(await db.query("select * from spiral.gsc_daily_page")).toHaveLength(2);
    // Instantly totals are replaced, not piled up: 4 ranges + the period before each = 8 periods x 2 campaigns.
    expect(await db.query("select * from spiral.instantly_range_totals")).toHaveLength(16);
    // Each email is looked up in Instantly once.
    expect(world.calls.filter((c) => c.includes("/leads/list"))).toHaveLength(0);
    // The second Search Console run only re-reads the last few days.
    expect(world.calls.filter((c) => c.includes("searchconsole"))).toHaveLength(3);
  });

  it("checks for new form entries every minute, logging a run only when one arrives", async () => {
    await connectGoogle();
    await sync();
    const runs = async () => (await db.query("select id from spiral.sync_runs")).length;
    const version = async () => (await db.query<{ v: string }>(DATA_VERSION_SQL))[0].v;
    const before = { runs: await runs(), version: await version() };
    const check = () => checkForms({ db, fetch: fakeApis(world), today: TODAY, config: CONFIG });

    expect(await check()).toEqual({ status: "nothing-new" });
    expect({ runs: await runs(), version: await version() }).toEqual(before); // Analytics' cache stays
    expect(await readMarker(db, "forms_checked_at")).not.toBeNull();

    world.gmailIds = [...world.gmailIds, "m6"];
    expect(await check()).toEqual({ status: "stored", rows: 1 });
    expect(await runs()).toBe(before.runs + 1);
    expect(await db.query("select stage, origin from spiral.people where email = 'nia@example.com'")).toEqual([
      { stage: "new", origin: "website" },
    ]);

    const lease = await acquireLease(db); // a daily sync is running
    expect(await check()).toEqual({ status: "busy" });
    await releaseLease(db, lease!);
  });

  it("a sign-up starts automations with its plan and the page it was filled on", async () => {
    await connectGoogle();
    await sync();
    const rows = await db.query<{ data: { formKind: string; entryType: string; plan: string | null; pageUrl?: string } }>(
      "select data from spiral.automation_events where type = 'form.submitted' order by id",
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const { data } of rows) expect(data).toMatchObject({ formKind: "signup", entryType: expect.stringMatching(/^(complete|abandoned)$/) });
    // The entries' own page addresses come along ("pick up where you left off" links back there).
    const pages = (await db.query<{ page_url: string | null }>("select page_url from spiral.form_entries where person_id is not null")).map((r) => r.page_url).filter(Boolean);
    expect(pages.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.data.pageUrl).filter(Boolean)).toEqual(expect.arrayContaining(pages));
  });

  it("counts an entry Gmail can't confirm came from the website in Analytics only, never in Leads", async () => {
    await connectGoogle();
    await sync();
    const events = async () => (await db.query("select id from spiral.automation_events")).length;
    const before = { people: (await db.query("select id from spiral.people")).length, events: await events() };
    world.gmailIds = [...world.gmailIds, "m7", "m8"];
    const results = await runSync({ db, fetch: fakeApis(world), today: TODAY, config: CONFIG }, ["forms"]);
    expect(results[0].message).toMatch(/2 entries came from a sender Gmail couldn't confirm/);
    expect(
      await db.query("select gmail_message_id as id, person_id, sender, sender_verified from spiral.form_entries where gmail_message_id in ('m1', 'm7', 'm8') order by 1"),
    ).toEqual([
      { id: "m1", person_id: expect.any(String), sender: "wordpress@spiralny.com", sender_verified: true },
      { id: "m7", person_id: null, sender: "wordpress@spiralny.com", sender_verified: false },
      { id: "m8", person_id: null, sender: "wordpress@spiralny.com", sender_verified: false },
    ]);
    // Bob isn't moved to Signed, Eve isn't added, and nothing can start an automation.
    expect(await db.query("select stage from spiral.people where email = 'bob@example.com'")).toEqual([{ stage: "new" }]);
    expect(await db.query("select id from spiral.people")).toHaveLength(before.people);
    expect(await events()).toBe(before.events);
  });

  it("never overwrites a source the team set by hand in Leads", async () => {
    await connectGoogle();
    await sync();
    const [jane] = await db.query<{ id: string }>("select id from spiral.people where email = 'jane@example.com'");
    // The team knows Jane's source isn't really known (Instantly and the sheet would both say otherwise).
    await updateField(db, "11111111-1111-4111-8111-111111111111", UpdateField.parse({ id: jane.id, field: "source", value: "unknown" }));
    await db.query("delete from spiral.instantly_lookups"); // look her up in Instantly again
    await sync();
    expect(await db.query("select source, source_detail from spiral.people where id = $1", [jane.id])).toEqual([
      { source: "unknown", source_detail: null },
    ]);
  });

  it("keeps sample data while a connected source has nothing to show", async () => {
    await connectGoogle();
    world.gmailIds = [];
    const results = await runSync({ db, fetch: fakeApis(world), today: TODAY, config: CONFIG }, ["forms"]);
    expect(results).toEqual([expect.objectContaining({ source: "forms", status: "skipped" })]);
    const view = await buildAnalytics(db, "28d", TODAY, TZ);
    expect(view.sources.find((s) => s.key === "forms")?.origin).toBe("sample");
  });

  it("records revoked Google access so the panel can ask for a reconnect", async () => {
    await connectGoogle();
    world.tokenStatus = 400;
    const results = await runSync({ db, fetch: fakeApis(world), today: TODAY, config: CONFIG }, ["gsc"]);
    expect(results[0]).toMatchObject({ source: "gsc", status: "error", message: expect.stringMatching(/Reconnect Google/) });
    expect((await getGoogleConnection(db))?.lastError).toMatch(/Reconnect Google/);
    const [run] = await db.query<{ status: string }>("select status from spiral.sync_runs");
    expect(run.status).toBe("error");
  });
});
