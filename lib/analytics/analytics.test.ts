import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { buildAnalytics } from "./build";
import { findings } from "./insights";
import { daysBetween, eachDay, reportedWindow, resolveRange, todayIn } from "./range";
import { sampleBySource, sampleKpis } from "./sample";
import { LEAD_SOURCES } from "./types";

const TZ = "America/New_York";
const TODAY = "2026-11-20";

describe("date ranges", () => {
  it("end yesterday and compare against the period just before", () => {
    const r = resolveRange("28d", TODAY);
    expect(r).toMatchObject({ start: "2026-10-23", end: "2026-11-19", previousStart: "2026-09-25", previousEnd: "2026-10-22" });
    expect(r.buckets).toHaveLength(28);
  });

  it("cover every day exactly once with week and month buckets", () => {
    for (const key of ["90d", "12m"] as const) {
      const r = resolveRange(key, TODAY);
      expect(r.buckets[0].start).toBe(r.start);
      expect(r.buckets.at(-1)!.end).toBe(r.end);
      const covered = r.buckets.flatMap((b) => eachDay(b.start, b.end));
      expect(covered).toEqual(eachDay(r.start, r.end));
    }
    expect(resolveRange("90d", TODAY).buckets.length).toBeLessThanOrEqual(14);
    expect(resolveRange("12m", TODAY).buckets.length).toBeLessThanOrEqual(13);
  });

  it("compare like with like when a source stops before the period ends", () => {
    const r = resolveRange("7d", TODAY); // Nov 13 to Nov 19, against Nov 6 to Nov 12
    // Search Console has reported through Nov 16: both windows stop three days short, on the same weekdays.
    const w = reportedWindow(r, "2026-11-16");
    expect(w).toEqual({
      current: { start: "2026-11-13", end: "2026-11-16" },
      previous: { start: "2026-11-06", end: "2026-11-09" },
      through: "2026-11-16",
      none: false,
    });
    expect(daysBetween(w.current.start, w.current.end)).toBe(daysBetween(w.previous.start, w.previous.end));
    expect(new Date(w.current.end).getUTCDay()).toBe(new Date(w.previous.end).getUTCDay());
    // Everything in: the whole period, nothing cut.
    expect(reportedWindow(r, "2026-11-19")).toMatchObject({ current: { end: "2026-11-19" }, previous: { end: "2026-11-12" }, through: null, none: false });
    expect(reportedWindow(r, "2026-11-20").through).toBeNull();
    // Nothing reported inside the period yet, or ever: no figure at all.
    expect(reportedWindow(r, "2026-11-12").none).toBe(true);
    expect(reportedWindow(r, undefined).none).toBe(true);
  });

  it("uses New York's calendar date", () => {
    // 03:30 UTC on Nov 21 is still Nov 20 in New York.
    expect(todayIn(TZ, new Date("2026-11-21T03:30:00Z"))).toBe("2026-11-20");
  });
});

describe("sample data", () => {
  it("is stable and adds up", () => {
    const r = resolveRange("90d", TODAY);
    expect(sampleKpis(r)).toEqual(sampleKpis(r));
    const leads = sampleKpis(r).find((k) => k.key === "leads")!.value;
    const bucketTotal = sampleBySource(r, "leads").reduce(
      (s, b) => s + LEAD_SOURCES.reduce((t, k) => t + b[k], 0),
      0,
    );
    expect(bucketTotal).toBe(leads);
  });

  it("gives every number a trend that adds up to it, one point per bucket", () => {
    for (const key of ["7d", "28d", "90d", "12m"] as const) {
      const r = resolveRange(key, TODAY);
      const kpis = sampleKpis(r);
      for (const k of kpis) {
        expect(k.trend).toHaveLength(r.buckets.length);
        expect(k.trend.reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(k.value);
      }
      const v = (key: string) => kpis.find((k) => k.key === key)!.value;
      // Same definition as the real numbers: started a form but never completed one.
      expect(v("unfinished")).toBe(v("leads") - v("signups"));
    }
  });
});

describe("buildAnalytics", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  afterEach(async () => db.close());

  it("shows sample data everywhere before any source has synced", async () => {
    const view = await buildAnalytics(db, "28d", TODAY, TZ);
    expect(view.sources.every((s) => s.origin === "sample")).toBe(true);
    expect(view.kpis.every((k) => k.origin === "sample")).toBe(true);
    expect([view.leadsBySource, view.pages, view.searches, view.coldEmail].every((s) => s.origin === "sample")).toBe(true);
  });

  it("switches each section to real data once its source syncs", async () => {
    await db.exec(`
      insert into spiral.sync_runs (source, status, finished_at) values
        ('forms', 'success', now()), ('gsc', 'success', now());
      insert into spiral.people (id, email, source) values
        ('11111111-1111-1111-1111-111111111111', 'cold@example.com', 'cold_email'),
        ('22222222-2222-2222-2222-222222222222', 'web@example.com', 'unknown');
      insert into spiral.form_entries (gmail_message_id, entry_type, received_at, email, page_url, person_id) values
        ('m1', 'abandoned', '2026-11-10T15:00:00Z', 'cold@example.com', 'https://spiralny.com/100-commission-brokerage/', '11111111-1111-1111-1111-111111111111'),
        ('m2', 'complete',  '2026-11-11T15:00:00Z', 'cold@example.com', 'https://spiralny.com/100-commission-brokerage/', '11111111-1111-1111-1111-111111111111'),
        ('m3', 'abandoned', '2026-11-12T15:00:00Z', 'web@example.com',  'https://spiralny.com/join-our-team/', '22222222-2222-2222-2222-222222222222'),
        ('m4', 'complete',  '2026-09-01T15:00:00Z', 'old@example.com',  'https://spiralny.com/', null);
      insert into spiral.gsc_daily_site (day, clicks, impressions, position) values
        ('2026-11-10', 12, 300, 6.5),
        ('2026-11-11', 5, 200, 3.0);
      insert into spiral.gsc_daily_page (day, page, clicks, impressions, position) values
        ('2026-11-10', 'https://spiralny.com/100-commission-brokerage/', 12, 300, 6.5),
        ('2026-11-11', 'https://spiralny.com/', 5, 200, 3.0);
      insert into spiral.gsc_daily (day, query, page, clicks, impressions, position) values
        ('2026-11-10', '100 commission brokerage ny', 'https://spiralny.com/100-commission-brokerage/', 9, 200, 5.0),
        ('2026-11-10', 'no split brokerage', 'https://spiralny.com/100-commission-brokerage/', 3, 100, 9.5);
    `);

    const view = await buildAnalytics(db, "28d", TODAY, TZ);
    const kpi = (key: string) => view.kpis.find((k) => k.key === key)!;

    expect(kpi("leads")).toMatchObject({ origin: "real", value: 2 });
    expect(kpi("signups")).toMatchObject({ origin: "real", value: 1 });
    expect(kpi("unfinished")).toMatchObject({ origin: "real", value: 1 });
    expect(kpi("googleClicks")).toMatchObject({ origin: "real", value: 17 });
    expect(kpi("visits").origin).toBe("sample"); // GA4 not synced yet

    // Trend lines add up to their numbers. Someone who started on Nov 10 and finished on
    // Nov 11 is not "unfinished" on either day, so that line never dips below zero.
    const at = (key: string, day: string) => kpi(key).trend[view.range.buckets.findIndex((b) => b.key === day)];
    for (const key of ["leads", "signups", "unfinished", "googleClicks"]) {
      expect(kpi(key).trend.reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(kpi(key).value);
      expect(kpi(key).trend.every((n) => n === null || n >= 0)).toBe(true);
    }
    expect([at("leads", "2026-11-10"), at("leads", "2026-11-12")]).toEqual([1, 1]);
    expect([at("unfinished", "2026-11-10"), at("unfinished", "2026-11-12")]).toEqual([0, 1]);
    expect(at("googleClicks", "2026-11-10")).toBe(12);
    // Days before Search Console's first recorded day (Nov 10 here) and after its last (Nov 11) are gaps, not zeros.
    expect(at("googleClicks", "2026-11-09")).toBeNull();
    expect(at("googleClicks", "2026-11-12")).toBeNull();
    // The daily search chart stops at the last day Search Console reported.
    expect(view.searches.daily.at(-1)?.day).toBe("2026-11-11");
    expect(kpi("replies").origin).toBe("sample");

    // Each person counted once, in the bucket of their first entry, under their source.
    const leadBuckets = view.leadsBySource.buckets;
    expect(leadBuckets.find((b) => b.key === "2026-11-10")?.cold_email).toBe(1);
    expect(leadBuckets.find((b) => b.key === "2026-11-11")?.cold_email).toBe(0);
    expect(leadBuckets.find((b) => b.key === "2026-11-12")?.unknown).toBe(1);
    expect(view.signupsBySource.buckets.find((b) => b.key === "2026-11-11")?.cold_email).toBe(1);

    const page = view.pages.rows.find((r) => r.path === "/100-commission-brokerage/")!;
    expect(view.pages.origin).toBe("real");
    expect(page).toMatchObject({ googleClicks: 12, leads: 1, signups: 1, visits: null });
    expect(page.topSearches[0]).toMatchObject({ query: "100 commission brokerage ny", clicks: 9 });

    expect(view.searches.daily[0].day).toBe(view.range.start);
    expect(view.searches.rows[0]).toMatchObject({ query: "100 commission brokerage ny", clicks: 9 });
    expect(view.coldEmail.origin).toBe("sample");
  });
});

describe("late and stopped sources", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
  });
  afterEach(async () => db.close());

  const noLong = { today: TODAY, search: null, leads: null, cold: null };
  /** Search Console: the same 10 clicks every day from `from` through `to`. */
  const flatSearch = (from: string, to: string) =>
    db.exec(`
      insert into spiral.sync_runs (source, status, finished_at) values ('gsc', 'success', now());
      insert into spiral.gsc_daily_site (day, clicks, impressions, position)
        select d::date, 10, 100, 5 from generate_series('${from}'::date, '${to}'::date, '1 day') d;`);

  it("never reads Search Console's late days as a fall", async () => {
    // Flat traffic, reported through Nov 16; the 7 days end Nov 19.
    await flatSearch("2026-10-01", "2026-11-16");
    const view = await buildAnalytics(db, "7d", TODAY, TZ);
    const clicks = view.kpis.find((k) => k.key === "googleClicks")!;
    // Four reported days against the same four days of the week before: no change, not -43%.
    expect(clicks).toMatchObject({ value: 40, previous: 40, through: "2026-11-16" });
    expect(clicks.noData).toBeUndefined();
    expect(view.searches).toMatchObject({ through: "2026-11-16", none: false, lastReported: "2026-11-16" });
    expect(view.searches.totals.clicks).toBe(40);
    expect(view.searches.previous?.clicks).toBe(40);
    expect(findings(view, noLong).map((f) => f.id)).not.toContain("search-clicks-change");
    // The days not reported yet are gaps in the trend, never zeros.
    expect(clicks.trend.slice(-3)).toEqual([null, null, null]);
  });

  it("still calls out a real fall, on the same days", async () => {
    await flatSearch("2026-10-01", "2026-11-12");
    await db.exec(`
      insert into spiral.gsc_daily_site (day, clicks, impressions, position)
        select d::date, 4, 100, 5 from generate_series('2026-11-13'::date, '2026-11-16'::date, '1 day') d;`);
    const view = await buildAnalytics(db, "7d", TODAY, TZ);
    expect(view.kpis.find((k) => k.key === "googleClicks")).toMatchObject({ value: 16, previous: 40 });
    const fall = findings(view, noLong).find((f) => f.id === "search-clicks-change")!;
    expect(fall.title).toBe("Google clicks fell 60%");
    expect(fall.detail).toContain("through Nov 16");
  });

  it("shows no figure for a source with nothing in the period, not a zero", async () => {
    await flatSearch("2026-10-01", "2026-11-10"); // last reported before the 7 days start (Nov 13)
    const view = await buildAnalytics(db, "7d", TODAY, TZ);
    const clicks = view.kpis.find((k) => k.key === "googleClicks")!;
    expect(clicks).toMatchObject({ noData: true, lastReported: "2026-11-10", previous: null });
    expect(clicks.trend.every((v) => v === null)).toBe(true);
    expect(view.searches).toMatchObject({ none: true, previous: null, lastReported: "2026-11-10" });
    expect(view.searches.daily).toEqual([]);
  });

  it("ends the lead trends at the last forms sync, and says which source is behind", async () => {
    // The forms last synced on Nov 16 (New York): Nov 17 to 19 are unknown, not zero.
    await db.exec(`
      insert into spiral.sync_runs (source, status, finished_at) values
        ('forms', 'success', '2026-11-16T15:00:00Z'), ('gsc', 'success', '2026-11-19T15:00:00Z');
      insert into spiral.form_entries (gmail_message_id, entry_type, received_at, email) values
        ('m1', 'abandoned', '2026-10-01T15:00:00Z', 'a@example.com'),
        ('m2', 'abandoned', '2026-11-14T15:00:00Z', 'b@example.com');
    `);
    const view = await buildAnalytics(db, "7d", TODAY, TZ);
    for (const key of ["leads", "unfinished"]) {
      const kpi = view.kpis.find((k) => k.key === key)!;
      expect(kpi.trend.slice(-3)).toEqual([null, null, null]);
      expect(kpi.trend.slice(0, 4)).toEqual([0, 1, 0, 0]);
      expect(kpi.through).toBe("2026-11-16");
    }
    // Three days without a sync is more than expected; one day isn't.
    const status = Object.fromEntries(view.sources.map((s) => [s.key, s.stale]));
    expect(status).toMatchObject({ forms: true, gsc: false, ga4: false });
  });
});

