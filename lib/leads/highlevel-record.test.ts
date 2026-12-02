/**
 * How what came from HighLevel reads on a lead's record: the history lines (brought over, matched,
 * moved to Signed, opt-outs, HighLevel's messages and calls, its forms with their answers, past
 * meetings), notes by their HighLevel author, the Appointments and Files panels, and the board's
 * "Came in through: HighLevel" filter.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { buildHistory, type EventRow, type MessageRow } from "./history";
import { leadsHref, parseLeadsParams } from "./params";
import { countByStage, readRecord } from "./queries";

const ME = "11111111-1111-4111-8111-111111111111";
const CTX = { liveAt: "2026-01-01T00:00:00Z", today: "2026-12-02" };
const CLOCK = { today: "2026-12-02", tz: "America/New_York" };
const moment = (at: Date | string) => new Date(at).toISOString().slice(0, 10);
const actorName = (id: string | null, name: string | null) => (id === null ? "Spiral OS" : id === ME ? "You" : (name ?? "A former teammate"));

const event = (kind: string, data: Record<string, unknown>, at = "2026-12-01T12:00:00Z"): EventRow => ({ id: kind, at, actor_id: null, actor_name: null, kind, data });
const message = (over: Partial<MessageRow>): MessageRow => ({
  id: "m",
  channel: "sms",
  direction: "out",
  at: "2025-06-01T12:00:00Z",
  subject: null,
  sender_id: null,
  sender_name: null,
  purpose: "conversation",
  provider: "highlevel",
  ...over,
});
const lines = (h: ReturnType<typeof buildHistory>) => h.map((x) => `${x.actor} ${x.text}${x.from ? ` [${x.from}]` : ""}`);

describe("history lines for what came from HighLevel", () => {
  it("says how they were brought over, and what HighLevel changed since", () => {
    const h = buildHistory({
      events: [
        event("imported", { addedAt: "2025-03-03T15:00:00Z", stage: "not_interested", why: "nothing happened in HighLevel since Jun 10, 2025", matched: false }, "2026-12-01T10:00:00Z"),
        event("stage", { from: "thinking", to: "signed", reason: "highlevel", why: "tagged “spiralny agent” in HighLevel" }, "2026-12-01T11:00:00Z"),
        event("stage", { from: "new", to: "contacted", reason: "highlevel_message" }, "2026-12-01T12:00:00Z"),
        event("opted_out", { channel: "sms", reason: "imported" }, "2026-12-01T13:00:00Z"),
        event("opted_in", { channel: "email", via: "highlevel" }, "2026-12-01T14:00:00Z"),
      ],
      forms: [],
      instantly: [],
      actorName,
      moment,
    });
    expect(lines(h)).toEqual([
      "Spiral OS started emails to them again (HighLevel no longer blocks them)",
      "Spiral OS stopped texts to them (do not disturb in HighLevel)",
      "Spiral OS moved them from New to Contacted with a message sent from HighLevel",
      "Spiral OS moved them to Signed: tagged “spiralny agent” in HighLevel",
      "Spiral OS brought them over from HighLevel (in HighLevel since Mar 3, 2025) into Not interested: nothing happened in HighLevel since Jun 10, 2025",
    ]);
    const matched = buildHistory({ events: [event("imported", { matched: true })], forms: [], instantly: [], actorName, moment });
    expect(lines(matched)).toEqual(["Spiral OS matched them with their HighLevel contact and added its history"]);
  });

  it("names who wrote each HighLevel message, and words calls", () => {
    const h = buildHistory({
      events: [],
      forms: [],
      instantly: [],
      messages: [
        message({ id: "1", at: "2025-06-01T12:00:00Z", channel: "email", purpose: "automated", subject: "Keep more of what you earn" }),
        message({ id: "2", at: "2025-06-02T12:00:00Z", from_name: "Marcel Bellucci" }),
        message({ id: "3", at: "2025-06-03T12:00:00Z", sender_id: ME }),
        message({ id: "4", at: "2025-06-04T12:00:00Z", direction: "in" }),
        message({ id: "5", at: "2025-06-05T12:00:00Z", channel: "call", direction: "in", call_seconds: 125, call_result: "answered" }),
        message({ id: "6", at: "2025-06-06T12:00:00Z", channel: "call", direction: "in", call_result: "no_answer" }),
        message({ id: "7", at: "2025-06-07T12:00:00Z", channel: "call", from_name: "Marcel Bellucci", call_result: "voicemail" }),
        message({ id: "8", at: "2025-06-08T12:00:00Z", channel: "call", from_name: "Marcel Bellucci", call_seconds: 40, call_result: "answered" }),
      ],
      actorName,
      moment,
    });
    expect(lines(h).reverse()).toEqual([
      "HighLevel emailed them: “Keep more of what you earn”",
      "Marcel Bellucci texted them [HighLevel]",
      "You texted them [HighLevel]",
      "They texted [HighLevel]",
      "They called (2 min) [HighLevel]",
      "They called and missed the team [HighLevel]",
      "Marcel Bellucci called them and left a voicemail [HighLevel]",
      "Marcel Bellucci called them (40 s) [HighLevel]",
    ]);
  });

  it("folds three or more automated emails in a row into one line", () => {
    const auto = (id: string, day: number, subject: string) => message({ id, at: `2025-08-${String(day).padStart(2, "0")}T12:00:00Z`, channel: "email", purpose: "automated", subject });
    const h = buildHistory({
      events: [],
      forms: [],
      instantly: [],
      messages: [
        auto("1", 18, "Appointment Confirmed"),
        auto("2", 19, "Your Appointment is in 1 Hour!"),
        auto("3", 19, "Your Appointment is in 1 Hour!"),
        message({ id: "4", at: "2025-08-20T12:00:00Z", direction: "in" }),
        auto("5", 21, "Welcome"),
        auto("6", 22, "Thanks"),
      ],
      actorName,
      moment,
    });
    expect(lines(h)).toEqual([
      "HighLevel emailed them: “Thanks”",
      "HighLevel emailed them: “Welcome”",
      "They texted [HighLevel]",
      "HighLevel sent them 3 automated emails, like “Your Appointment is in 1 Hour!” and “Appointment Confirmed”",
    ]);
    expect(h.at(-1)!.when).toBe("2025-08-19");
  });

  it("shows HighLevel forms with their answers, and meetings that already happened", () => {
    const h = buildHistory({
      events: [],
      forms: [],
      instantly: [],
      highLevelForms: [
        {
          id: "s1",
          form_name: "Welcome Form",
          submitted_at: "2025-04-01T12:00:00Z",
          answers: [
            { label: "Your Bio", value: "Top producer" },
            { label: "Photo", file: { id: "f1", name: "ann.jpg" } },
            { label: "Not copied yet", file: { url: "https://x", name: "later.jpg" } },
          ],
        },
      ],
      appointments: [
        { id: "a1", title: "Ann x SPiRALNY", starts_at: "2025-04-02T14:00:00Z", status: "confirmed" },
        { id: "a2", title: null, starts_at: "2025-05-02T14:00:00Z", status: "no_show" },
        { id: "a3", title: null, starts_at: "2025-06-02T14:00:00Z", status: "canceled" },
        { id: "a4", title: "Next week", starts_at: "2026-12-09T14:00:00Z", status: "booked" },
      ],
      actorName,
      moment,
      now: new Date("2026-12-02T12:00:00Z"),
    });
    expect(lines(h)).toEqual(["They had a meeting canceled", "They missed a meeting", "They met with the team (“Ann x SPiRALNY”)", "They filled the Welcome Form [HighLevel]"]);
    expect(h.at(-1)!.answers).toEqual([
      { label: "Your Bio", value: "Top producer" },
      { label: "Photo", file: { id: "f1", name: "ann.jpg" } },
    ]);
  });
});

describe("the record and the board", () => {
  let db: Db;
  let id: string;
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'owner@example.com', 'Marcel', 'owner')", [ME]);
    [{ id }] = await db.query<{ id: string }>("insert into spiral.people (full_name, email, origin, stage) values ('Ann Agent', 'ann@example.com', 'highlevel', 'signed') returning id");
    await db.query("insert into spiral.people (full_name, email, origin) values ('Web Lead', 'web@example.com', 'website')");
    await db.query(
      `insert into spiral.lead_notes (person_id, body, author_id, author_name, source, external_id, created_at, updated_at) values
         ($1, 'From Manuel', null, 'Manuel Escalona', 'highlevel', 'n1', '2025-05-01T12:00:00Z', '2025-05-01T12:00:00Z'),
         ($1, 'From Marcel', $2, 'Marcel Bellucci', 'highlevel', 'n2', '2025-05-02T12:00:00Z', '2025-05-02T12:00:00Z')`,
      [id, ME],
    );
    await db.query(
      `insert into spiral.appointments (person_id, source, external_id, calendar, title, starts_at, ends_at, status, location) values
         ($1, 'highlevel', 'e1', 'SPiRALNY meetings', 'Ann x SPiRALNY', '2025-04-02T14:00:00Z', '2025-04-02T14:30:00Z', 'showed', '575 Fifth Avenue'),
         ($1, 'highlevel', 'e2', 'SPiRALNY meetings', null, now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', null)`,
      [id],
    );
    await db.query(
      "insert into spiral.files (person_id, storage_path, filename, content_type, size_bytes, sha256, source, source_ref, label) values ($1, 'files/00000000-0000-4000-8000-000000000001', 'ann.jpg', 'image/jpeg', 2048, 'x', 'highlevel', 'u1', 'Upload your Professional Photo')",
      [id],
    );
  });
  afterEach(async () => {
    await db.close();
  });

  it("credits HighLevel notes to their author, and lists appointments and files", async () => {
    const rec = (await readRecord(db, id, ME, CLOCK))!;
    expect(rec.notes.map((n) => ({ author: n.author, mine: n.mine, from: n.from }))).toEqual([
      { author: "You", mine: true, from: "HighLevel" },
      { author: "Manuel Escalona", mine: false, from: "HighLevel" },
    ]);
    expect(rec.appointments).toMatchObject([
      { title: "Meeting", status: "confirmed", upcoming: true, minutes: 60, from: "HighLevel" },
      { title: "Ann x SPiRALNY", status: "showed", upcoming: false, minutes: 30, location: "575 Fifth Avenue" },
    ]);
    expect(rec.files).toEqual([
      { id: expect.any(String), name: "ann.jpg", contentType: "image/jpeg", size: 2048, label: "Upload your Professional Photo", image: true, when: expect.any(String) },
    ]);
    expect(rec.history.some((h) => h.text === "met with the team (“Ann x SPiRALNY”)")).toBe(true);
  });

  it("filters the board to people who came in through HighLevel", async () => {
    const view = parseLeadsParams({ from: "highlevel" });
    expect(view.filters.origin).toBe("highlevel");
    expect(leadsHref(view)).toBe("/leads?from=highlevel");
    expect(parseLeadsParams({ from: "somewhere" }).filters.origin).toBeNull();
    const counts = await countByStage(db, view.filters, ME, CTX);
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(1);
    expect(counts.signed).toBe(1);
    expect(Object.values(await countByStage(db, parseLeadsParams({ from: "website" }).filters, ME, CTX)).reduce((a, b) => a + b, 0)).toBe(1);
  });
});
