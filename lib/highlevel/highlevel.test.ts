/**
 * The HighLevel import: the read-only client, every mapping rule, and whole runs (preview, import,
 * a second import, a change check, a paused run) against a fake HighLevel on embedded Postgres.
 * The fake records every request, so the tests also prove Spiral OS only ever read from HighLevel,
 * and the database is searched end to end for a password that must never be stored.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { Fetch } from "@/lib/sources/http";
import {
  dispositionName,
  highLevel,
  HighLevelAuthError,
  HighLevelRefused,
  type HlContact,
  type HlCustomField,
  type HlEvent,
  type HlMessage,
  type HlNote,
  type HlOpportunity,
  type HlSubmission,
} from "@/lib/sources/highlevel";
import { localStorageAt } from "@/lib/storage";
import {
  activeLately,
  appointmentStatus,
  cleanValue,
  contactName,
  eventTime,
  factsFromEvent,
  factsFromMessage,
  fieldTarget,
  isSecret,
  messageFrom,
  optedOutChannels,
  placement,
  planFrom,
  reasonsFor,
  tidyText,
} from "./map";
import { archiveCsv, csvCell } from "./archive";
import { isOwnAddress } from "./rules";
import { readMarker } from "@/lib/sync/lease";
import { currentRun, eventWindows, runSlice, startRun, stopRun, type ImportDeps } from "./run";
import { submissionAnswers } from "./store";
import type { Ref } from "./types";

// The real time (to the minute): runs stamp their markers with the database's own clock, so a
// fixed date here would make the change check's window depend on when the tests run.
const NOW = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const label = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }).format(new Date(iso));

// ---------------------------------------------------------------------------------------------
// A fake HighLevel

type World = {
  users: { id: string; name: string; email: string }[];
  fields: HlCustomField[];
  contacts: HlContact[];
  notes: Record<string, HlNote[]>;
  messages: HlMessage[]; // every type, emails included
  submissions: HlSubmission[];
  opportunities: HlOpportunity[];
  events: HlEvent[];
  files: Record<string, { bytes: Uint8Array<ArrayBuffer>; type: string }>;
  dailyRemaining?: number;
};

function fakeHighLevel(world: World) {
  const calls: { method: string; url: URL; headers: Record<string, string>; body: unknown }[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "x-ratelimit-daily-remaining": String(world.dailyRemaining ?? 150_000) },
    });
  const fetchFn: Fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, headers, body });
    const q = url.searchParams;
    const path = url.pathname;
    if (url.hostname !== "services.leadconnectorhq.com" || path.startsWith("/documents/") || path.endsWith("/recording")) {
      const f = world.files[url.toString()];
      // HighLevel names every recording audio.mp3 (it's a WAV); Spiral OS names it by what it is.
      const disposition: Record<string, string> = path.endsWith("/recording") ? { "content-disposition": 'attachment; filename="audio.mp3"' } : {};
      return f ? new Response(f.bytes, { headers: { "content-type": f.type, ...disposition } }) : new Response("", { status: 404 });
    }
    if (path === "/users/") return json({ users: world.users });
    if (path.endsWith("/customFields")) return json({ customFields: world.fields });
    if (path === "/opportunities/pipelines")
      return json({
        pipelines: [
          {
            id: "pipe",
            name: "Agent Recruiting",
            stages: ["Cold", "Warm", "No Show", "Appointment Booked", "Interviewed", "Onboarding", "Spiral Agent"].map((n) => ({ id: `st-${n}`, name: n })),
          },
        ],
      });
    if (path === "/calendars/") return json({ calendars: [{ id: "cal1", name: "SPiRALNY meetings" }] });
    if (path === "/forms/")
      return json({
        forms: [
          { id: "f-contact", name: "Contact Form" },
          { id: "f-welcome", name: "Welcome Form" },
        ],
      });
    if (path === "/contacts/search" && method === "POST") {
      let list = [...world.contacts];
      const gte = body.filters?.find((f: { field: string }) => f.field === "dateUpdated")?.value?.gte;
      if (gte) list = list.filter((c) => (c.dateUpdated ?? "") >= gte);
      const sortField = body.sort?.[0]?.field ?? "dateAdded";
      list.sort((a, b) => String(a[sortField as keyof HlContact]).localeCompare(String(b[sortField as keyof HlContact])) || a.id.localeCompare(b.id));
      const start = body.searchAfter ? list.findIndex((c) => c.id === body.searchAfter[1]) + 1 : 0;
      const page = list.slice(start, start + body.pageLimit).map((c) => ({ ...c, searchAfter: [Date.parse(String(c[sortField as keyof HlContact])), c.id] }));
      return json({ contacts: page, total: list.length });
    }
    const notesMatch = /^\/contacts\/([^/]+)\/notes$/.exec(path);
    if (notesMatch) return json({ notes: world.notes[notesMatch[1]] ?? [] });
    if (path === "/conversations/messages/export") {
      let list = world.messages.filter((m) => (q.get("channel") === "Email" ? m.messageType === "TYPE_EMAIL" : m.messageType !== "TYPE_EMAIL"));
      if (q.get("contactId")) list = list.filter((m) => m.contactId === q.get("contactId"));
      if (q.get("startDate")) list = list.filter((m) => (m.dateAdded ?? "") >= q.get("startDate")!);
      list.sort((a, b) => String(a.dateAdded).localeCompare(String(b.dateAdded)));
      const limit = Number(q.get("limit"));
      const start = Number(q.get("cursor") ?? 0);
      const page = list.slice(start, start + limit);
      return json({ messages: page, nextCursor: start + limit < list.length ? String(start + limit) : null, total: list.length });
    }
    if (path === "/forms/submissions") {
      const list = world.submissions.filter((s) => !q.get("startAt") || (s.createdAt ?? "") >= q.get("startAt")!);
      const page = Number(q.get("page"));
      const limit = Number(q.get("limit"));
      return json({ submissions: list.slice((page - 1) * limit, page * limit), meta: { total: list.length } });
    }
    if (path === "/opportunities/search") {
      const page = Number(q.get("page"));
      const limit = Number(q.get("limit"));
      return json({ opportunities: world.opportunities.slice((page - 1) * limit, page * limit), meta: { total: world.opportunities.length } });
    }
    if (path === "/calendars/events") {
      const from = Number(q.get("startTime"));
      const to = Number(q.get("endTime"));
      return json({ events: world.events.filter((e) => e.calendarId === q.get("calendarId") && Date.parse(String(e.startTime)) >= from && Date.parse(String(e.startTime)) < to) });
    }
    return json({ message: "not found" }, 404);
  };
  return { fetchFn, calls };
}

// ---------------------------------------------------------------------------------------------
// The world: one of each kind of contact

const PASSWORD = "hunter2-Secret!";
const PHOTO = "https://services.leadconnectorhq.com/documents/download/photo1";
const RECORDING = "https://services.leadconnectorhq.com/conversations/messages/m-cara-call/locations/loc1/recording";
const PICTURE = "https://static-assets.internal.usercontent.site/conversations-assets/location/loc1/contact/ben/pic.jpeg";
const FIELDS: HlCustomField[] = [
  { id: "fpw", name: "Create your Password", fieldKey: "contact.create_your_password", dataType: "TEXT" },
  { id: "fbio", name: "Your Bio", fieldKey: "contact.your_bio", dataType: "LARGE_TEXT" },
  { id: "flic", name: "Agent License Number", fieldKey: "contact.agent_license_number", dataType: "TEXT" },
  { id: "ftitle", name: "Agent Title", fieldKey: "contact.agent_title", dataType: "TEXT" },
  { id: "fli", name: "Agent Linkedin", fieldKey: "contact.agent_linkedin", dataType: "TEXT" },
  { id: "fphoto", name: "Upload your Professional Photo", fieldKey: "contact.upload_your_professional_photo", dataType: "FILE_UPLOAD" },
];

const contact = (id: string, over: Partial<HlContact>): HlContact => ({
  id,
  firstName: id.toUpperCase(),
  lastName: "Test",
  tags: [],
  dnd: false,
  dndSettings: {},
  dateAdded: "2025-03-01T12:00:00.000Z",
  dateUpdated: "2025-06-01T12:00:00.000Z",
  lastActivity: null,
  customFields: [],
  ...over,
});
const msg = (id: string, contactId: string, over: Partial<HlMessage>): HlMessage => ({
  id,
  contactId,
  conversationId: `conv-${contactId}`,
  messageType: "TYPE_SMS",
  direction: "outbound",
  status: "delivered",
  dateAdded: daysAgo(10),
  body: "Hello",
  ...over,
});

function makeWorld(): World {
  return {
    users: [
      { id: "u-marcel", name: "Marcel Bellucci", email: "owner@example.com" },
      { id: "u-manuel", name: "Manuel Escalona", email: "manuel@example.com" },
    ],
    fields: FIELDS,
    contacts: [
      contact("ann", {
        firstName: "Ann",
        lastName: "Agent",
        email: "Ann@Example.com",
        phone: "+19175550101",
        tags: ["spiralny agent"],
        lastActivity: daysAgo(400),
        customFields: [
          { id: "fpw", value: PASSWORD },
          { id: "fbio", value: "Top producer in Queens." },
          { id: "flic", value: "10401234567" },
          { id: "fli", value: "linkedin.com/in/ann" },
        ],
      }),
      contact("ben", { firstName: "Ben", email: "ben@example.com", phone: "+19175550102", customFields: [{ id: "flic", value: "0" }] }),
      contact("cara", { firstName: "Cara", phone: "+19175550103", tags: ["indeed import"] }),
      contact("dan", { firstName: "Dan", phone: "+19175550104", dndSettings: { SMS: { status: "permanent" } } }),
      contact("eve", { firstName: "Eve", email: "eve@example.com", tags: ["indeed import"] }),
      contact("fay", { firstName: "Fay", lastName: "Insta", email: null, phone: null, lastActivity: daysAgo(3) }),
      contact("gus", { firstName: "Gus", lastName: "Hlname", email: "GUS@example.com", tags: ["100% benefits"], lastActivity: daysAgo(20) }),
      contact("hal", { firstName: "Hal", email: "hal@example.com" }),
      contact("ivy", { firstName: "Ivy", email: "ivy@example.com", phone: "+19175550109", dnd: true }),
      contact("jo", { firstName: "Jo", email: "jo@example.com", lastActivity: daysAgo(15) }),
      contact("ven", { firstName: null, lastName: null, contactName: "billing@vendor.example", email: "billing@vendor.example", lastActivity: daysAgo(2) }),
      contact("sup", { firstName: "Support", email: "support@spiralny.com", tags: ["spiralny agent"] }),
      contact("man", { firstName: "Manuel", email: "manuel@example.com", tags: ["100% benefits"] }),
    ],
    notes: {
      ben: [{ id: "n1", body: "<p>Called, wants the 100% plan.</p>", userId: "u-manuel", dateAdded: daysAgo(9) }],
      gus: [{ id: "n2", body: "Met at the open house.", userId: "u-marcel", dateAdded: daysAgo(30) }],
    },
    messages: [
      msg("m-ben-out", "ben", { source: "app", userId: "u-marcel", body: "Hi Ben, it's Marcel", dateAdded: daysAgo(8), attachments: [PICTURE] }),
      msg("m-ben-mail", "ben", { messageType: "TYPE_EMAIL", direction: "inbound", body: "<p>Thanks Marcel!</p><p>On Tue, Marcel wrote:</p><p>&gt; old</p>", contentType: "text/html", subject: "Re: Spiral NY", from: "Ben <ben@example.com>", to: ["info@spiralny.com"], threadId: "hl-thread-1", dateAdded: daysAgo(7) }),
      msg("m-cara-in", "cara", { direction: "inbound", body: "Who is this?", dateAdded: "2025-06-10T15:00:00.000Z", attachments: ["https://evil.example.com/x.png"] }),
      msg("m-cara-drip", "cara", { messageType: "TYPE_EMAIL", source: "workflow", body: "<html><body><h1>100% commission</h1><p>Keep more</p></body></html>", contentType: "text/html", subject: "Keep more of what you earn", from: "Spiral NY <info@mail.spiralnewyork.com>", to: ["cara@x.com"], dateAdded: "2025-06-11T15:00:00.000Z" }),
      msg("m-cara-call", "cara", {
        messageType: "TYPE_CALL",
        direction: "inbound",
        body: "",
        meta: { callDuration: "125", callStatus: "completed" },
        dateAdded: "2025-06-12T15:00:00.000Z",
        attachments: ["https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/RE1"], // the carrier's copy: never read
      }),
      msg("m-dan-stop", "dan", { direction: "inbound", body: "STOP", dateAdded: "2025-06-10T15:00:00.000Z" }),
      msg("m-eve-rvm", "eve", { messageType: "TYPE_CAMPAIGN_VOICEMAIL", source: "workflow", dateAdded: "2025-06-01T15:00:00.000Z" }),
      msg("m-fay-ig", "fay", { messageType: "TYPE_INSTAGRAM", direction: "inbound", body: "hey", dateAdded: daysAgo(3) }),
      msg("m-ivy-sched", "ivy", { status: "scheduled", source: "workflow", body: "Reminder", dateAdded: daysAgo(-2) }),
      msg("m-jo-confirm", "jo", { messageType: "TYPE_EMAIL", source: "workflow", subject: "✅ Appointment Confirmed – See you soon", body: "<p>See you Thursday</p>", contentType: "text/html", dateAdded: daysAgo(15) }),
      msg("m-ven-in", "ven", { messageType: "TYPE_EMAIL", direction: "inbound", subject: "Final notice: invoice", body: "Pay now", from: "billing@vendor.example", dateAdded: daysAgo(2) }),
    ],
    submissions: [
      { id: "s-ben", contactId: "ben", formId: "f-contact", createdAt: daysAgo(12), others: { full_name: "Ben Test", email: "ben@example.com", vwZy: "How do I join?", ip: "1.2.3.4", eventData: { x: 1 } } },
      {
        id: "s-ann",
        contactId: "ann",
        formId: "f-welcome",
        createdAt: "2025-04-01T12:00:00.000Z",
        others: {
          first_name: "Ann",
          fpw: PASSWORD,
          password: PASSWORD,
          fbio: "Top producer in Queens.",
          fphoto: { "uuid-1": { meta: { originalname: "ann.jpg", mimetype: "image/jpeg", size: 4 }, url: PHOTO, documentId: "d1" } },
          signatureHash: "abc",
        },
      },
      { id: "s-ivy", contactId: "ivy", formId: "f-contact", createdAt: daysAgo(5), others: { email: "ivy@example.com" } },
    ],
    opportunities: [{ id: "o-cara", contactId: "cara", pipelineId: "pipe", pipelineStageId: "st-Cold", status: "open", createdAt: "2025-04-01T00:00:00.000Z", updatedAt: "2025-04-01T00:00:00.000Z" }],
    events: [{ id: "e-hal", calendarId: "cal1", contactId: "hal", title: "Hal x SPiRALNY", appointmentStatus: "confirmed", startTime: daysAgo(6), endTime: daysAgo(6), address: "575 Fifth Avenue" }],
    files: {
      [PHOTO]: { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), type: "image/jpeg" },
      [RECORDING]: { bytes: new Uint8Array([0x52, 0x49, 0x46]), type: "audio/x-wav" }, // HighLevel serves WAV, named audio.mp3
      [PICTURE]: { bytes: new Uint8Array([1, 2, 3, 4, 5]), type: "image/jpeg" },
    },
  };
}

// ---------------------------------------------------------------------------------------------

describe("the HighLevel client", () => {
  const cfg = { token: "pit-test-token", locationId: "loc1" };
  const quick = { minGapMs: 0, sleep: async () => {} };

  it("reads a file's name as sent: a plain name with a % stays, an encoded one is decoded, paths are dropped", () => {
    expect(dispositionName('attachment; filename="100% Benefits.pdf"')).toBe("100% Benefits.pdf");
    expect(dispositionName("attachment; filename*=UTF-8''Jos%C3%A9%20ID.jpg")).toBe("José ID.jpg");
    expect(dispositionName("attachment; filename=\"a.pdf\"; filename*=UTF-8''b%20c.pdf")).toBe("b c.pdf");
    expect(dispositionName("inline; filename=plain.png")).toBe("plain.png");
    expect(dispositionName('attachment; filename="../../etc/x.pdf"')).toBe("x.pdf");
    expect(dispositionName("attachment; filename*=UTF-8''%E0%A4%A")).toBeNull();
    expect(dispositionName("attachment")).toBeNull();
  });

  it("only ever reads: GET, and POST to the contact search alone", async () => {
    const world = makeWorld();
    const { fetchFn, calls } = fakeHighLevel(world);
    const hl = highLevel(fetchFn, cfg, quick);
    await hl.searchContacts({ pageLimit: 2 });
    await hl.notes("ben");
    await hl.exportMessages({ contactId: "ben", channel: "Email" });
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(["POST /contacts/search", "GET /contacts/ben/notes", "GET /conversations/messages/export"]);
    expect(calls[0].headers.authorization).toBe("Bearer pit-test-token");
    expect(calls[0].headers.version).toBe("2021-07-28");
    expect(calls[2].headers.version).toBe("2021-04-15");
    expect(calls[0].body).toEqual({ locationId: "loc1", pageLimit: 2 });
  });

  it("refuses to download from anywhere but HighLevel, and sends the token only to its API", async () => {
    const world = makeWorld();
    world.files["https://files.leadconnectorhq.com/file/x/logo.png"] = { bytes: new Uint8Array([1]), type: "image/png" };
    const { fetchFn, calls } = fakeHighLevel(world);
    const hl = highLevel(fetchFn, cfg, quick);
    await expect(hl.file("https://evil.example.com/x.jpg")).rejects.toBeInstanceOf(HighLevelRefused);
    await expect(hl.file("http://services.leadconnectorhq.com/documents/download/photo1")).rejects.toBeInstanceOf(HighLevelRefused);
    await expect(hl.file("https://storage.googleapis.com/other-bucket/x")).rejects.toBeInstanceOf(HighLevelRefused);
    expect(calls).toHaveLength(0);
    const photo = await hl.file(PHOTO);
    expect(photo.contentType).toBe("image/jpeg");
    expect(calls[0].headers.authorization).toBe("Bearer pit-test-token");
    await hl.file("https://files.leadconnectorhq.com/file/x/logo.png");
    expect(calls[1].headers.authorization).toBeUndefined();
  });

  it("follows a redirect only to HighLevel's own hosts, without the token", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const redirecting: Fetch = async (input, init) => {
      const url = String(input);
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      expect(init?.redirect).toBe("manual");
      if (url.endsWith("/documents/download/ok")) return new Response(null, { status: 302, headers: { location: "https://files.leadconnectorhq.com/f/1.png" } });
      if (url.endsWith("/documents/download/bad")) return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
      return new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/png" } });
    };
    const hl = highLevel(redirecting, cfg, quick);
    expect((await hl.file("https://services.leadconnectorhq.com/documents/download/ok")).bytes).toEqual(new Uint8Array([1, 2]));
    expect(seen.map((x) => [x.url, x.auth])).toEqual([
      ["https://services.leadconnectorhq.com/documents/download/ok", "Bearer pit-test-token"],
      ["https://files.leadconnectorhq.com/f/1.png", null],
    ]);
    await expect(hl.file("https://services.leadconnectorhq.com/documents/download/bad")).rejects.toBeInstanceOf(HighLevelRefused);
    expect(seen.at(-1)!.url).not.toContain("evil");
  });

  it("gives requests made side by side their own slots, never a burst", async () => {
    const waits: number[] = [];
    const ok: Fetch = async () => new Response(JSON.stringify({ notes: [] }));
    const hl = highLevel(ok, cfg, { minGapMs: 125, now: () => 1000, sleep: async (ms) => void waits.push(ms) });
    await Promise.all([hl.notes("a"), hl.notes("b"), hl.notes("c")]);
    expect(waits).toEqual([125, 250]);
  });

  it("waits out a rate limit, stops on a refused token, and stops before the day's budget runs out", async () => {
    let n = 0;
    const waits: number[] = [];
    const limited: Fetch = async () => {
      n++;
      if (n === 1) return new Response("{}", { status: 429, headers: { "x-ratelimit-interval-milliseconds": "10000" } });
      return new Response(JSON.stringify({ notes: [] }), { headers: { "x-ratelimit-daily-remaining": n === 2 ? "19000" : "1" } });
    };
    const hl = highLevel(limited, cfg, { minGapMs: 0, sleep: async (ms) => void waits.push(ms) });
    expect(await hl.notes("a")).toEqual([]);
    expect(waits).toEqual([10000]);
    await expect(hl.notes("b")).rejects.toThrow(/daily request limit/);
    expect(n).toBe(2); // no third request was made

    const refused: Fetch = async () => new Response('{"message":"Invalid JWT"}', { status: 401 });
    await expect(highLevel(refused, cfg, quick).notes("a")).rejects.toBeInstanceOf(HighLevelAuthError);
  });
});

describe("mapping rules", () => {
  it("never keeps a password, PIN or social security number", () => {
    for (const s of ["Create your Password", "contact.create_your_password", "password", "Passcode", "PIN", "SSN", "Social Security Number"]) expect(isSecret(s)).toBe(true);
    for (const s of ["Your Bio", "Opinion", "Spinach", "Agent Linkedin", "Company"]) expect(isSecret(s)).toBe(false);
    expect(fieldTarget(FIELDS[0])).toEqual({ to: "skip" });
  });

  it("maps HighLevel's fields to Spiral OS's", () => {
    expect(fieldTarget(FIELDS[1])).toEqual({ to: "custom", key: "bio", label: "Bio", kind: "long_text" });
    expect(fieldTarget(FIELDS[2])).toEqual({ to: "license" });
    expect(fieldTarget(FIELDS[5])).toEqual({ to: "file", label: "Upload your Professional Photo" });
    expect(fieldTarget({ name: "Multi Line 5i5q", fieldKey: "contact.multi_line_5i5q", dataType: "LARGE_TEXT" })).toEqual({ to: "custom", key: "multi_line_5i5q", label: "Multi Line 5i5q", kind: "long_text" });
    expect(fieldTarget({ name: "2nd phone", fieldKey: "contact.2nd_phone", dataType: "TEXT" })).toMatchObject({ key: "hl_2nd_phone" });
  });

  it("drops placeholders and keeps real values", () => {
    expect(cleanValue("0")).toBeNull();
    expect(cleanValue(" N/A ")).toBeNull();
    expect(cleanValue("--")).toBeNull();
    expect(cleanValue("No")).toBe("No");
    expect(cleanValue(["a", "", "b"])).toBe("a, b");
    expect(cleanValue({ url: "x" })).toBeNull();
    expect(cleanValue(10401234567)).toBe("10401234567");
  });

  it("reads opt-outs from DND, each channel's DND and the opt-out tag", () => {
    expect(optedOutChannels({ dnd: true })).toEqual(["email", "sms", "call"]);
    expect(optedOutChannels({ dndSettings: { SMS: { status: "permanent" }, Email: { status: "inactive" } } })).toEqual(["sms"]);
    expect(optedOutChannels({ dndSettings: { Email: { status: "active" }, Call: { status: "active" } } })).toEqual(["email", "call"]);
    expect(optedOutChannels({ tags: ["Opt-Out"] })).toEqual(["email", "sms"]);
    expect(optedOutChannels({ dndSettings: {} })).toEqual([]);
  });

  it("only sets a plan HighLevel states plainly", () => {
    expect(planFrom(["park license"], null)).toBe("Park Your License");
    expect(planFrom([], "Park License Program")).toBe("Park Your License");
    expect(planFrom(["referral agent"], null)).toBe("Referral");
    expect(planFrom([], "Referral Coordinator at Compass")).toBeNull();
    expect(planFrom([], null, ["Welcome Referral Agent Form"])).toBe("Referral");
    expect(planFrom(["welcome new agent"], "Real Estate Agent")).toBeNull();
    expect(planFrom([], "100% Commission Program")).toBe("100%");
  });

  it("brings over real leads and agents, and leaves prospect lists in the archive", () => {
    const r = (c: { tags?: string[] }, f = {}) => reasonsFor({ tags: c.tags ?? [] }, f);
    expect(r({ tags: ["indeed import", "spiralny agents lead"] })).toEqual([]);
    expect(r({ tags: ["opt-out"] })).toEqual([]);
    expect(r({ tags: ["Spiralny Agent"] })).toEqual(["tag"]);
    expect(r({}, { forms: ["Contact Form"] })).toEqual(["form"]);
    expect(r({}, { lastIn: daysAgo(400) })).toEqual(["reached_out"]);
    expect(r({}, { lastMail: daysAgo(1) })).toEqual([]); // an email alone (vendors, spam) isn't a lead
    expect(r({}, { firstOut: daysAgo(400) })).toEqual(["by_hand"]);
    expect(r({}, { opp: { stage: "Cold", status: "open", at: daysAgo(500) } })).toEqual(["pipeline"]);
    expect(r({}, { met: daysAgo(500) })).toEqual(["appointment"]);
    expect(r({}, { booked: daysAgo(30) })).toEqual(["appointment"]); // HighLevel confirmed a meeting booked elsewhere
    // HighLevel's "last activity" alone isn't a reason (vendors and spam emailing info@ count there).
    expect(r({})).toEqual([]);
    expect(activeLately(daysAgo(100), NOW)).toBe(true);
    expect(activeLately(daysAgo(400), NOW)).toBe(false);
  });

  it("never uses an email address as a name", () => {
    expect(contactName({ firstName: null, lastName: null, contactName: "someone@example.com" })).toBeNull();
    expect(contactName({ contactName: "(207) 555-2254" })).toBeNull();
    expect(contactName({ firstName: "José", lastName: "Núñez" })).toBe("José Núñez");
    expect(contactName({ firstName: "jane", lastName: "doe" })).toBe("Jane Doe");
    expect(contactName({ firstName: "Mary-Kate", lastName: "O'Neil" })).toBe("Mary-Kate O'Neil");
    expect(contactName({ contactName: "dana whitfield" })).toBe("Dana Whitfield");
    expect(contactName({ firstName: "ALEX", lastName: "SAMPLEMAN" })).toBe("Alex Sampleman");
    expect(contactName({ firstName: "mary-kate", lastName: "o'neil" })).toBe("Mary-Kate O'Neil");
    expect(contactName({ firstName: "Ronald", lastName: "McDonald" })).toBe("Ronald McDonald");
  });

  it("never takes Spiral NY's own addresses for leads", () => {
    const team = new Set(["manuel@spiralny.com", "owner@example.com"]);
    expect(isOwnAddress("support@spiralny.com", team)).toBe(true);
    expect(isOwnAddress("Info@SpiralNY.com", team)).toBe(true);
    expect(isOwnAddress("spiralny.com@email.spiralnyrealestate.com", team)).toBe(false); // a vendor's made-up address: no reason anyway
    expect(isOwnAddress("noreply@mail.spiralnewyork.com", team)).toBe(true);
    expect(isOwnAddress("manuel@spiralny.com", team)).toBe(true); // the team
    expect(isOwnAddress("sarah.agent@spiralny.com", team)).toBe(false); // an agent's own address
    expect(isOwnAddress("info@gmail.com", team)).toBe(false);
    expect(isOwnAddress(null, team)).toBe(false);
  });

  it("places each person by what happened, keeping the open stages for live leads", () => {
    const p = (f: object, c: { tags?: string[]; lastActivity?: string | null } = {}, out: ("email" | "sms" | "call")[] = []) =>
      placement({ tags: c.tags ?? [], lastActivity: c.lastActivity ?? null }, f, out, NOW, label);
    expect(p({}, { tags: ["spiralny agent"] })).toEqual({ stage: "signed", kind: "agent", why: "tagged “spiralny agent” in HighLevel" });
    expect(p({ welcome: true, lastIn: daysAgo(900) })).toMatchObject({ stage: "signed", kind: "agent" });
    expect(p({ opp: { stage: "Spiral Agent", status: "won", at: daysAgo(400) } })).toMatchObject({ stage: "signed" });
    expect(p({ lastIn: daysAgo(2) }, {}, ["email", "sms"])).toEqual({ stage: "not_interested", kind: "lead", why: "opted out in HighLevel" });
    expect(p({ opp: { stage: "Warm", status: "lost", at: daysAgo(2) } })).toMatchObject({ stage: "not_interested", why: "marked lost in HighLevel" });
    expect(p({ lastIn: "2025-06-10T15:00:00.000Z" })).toEqual({ stage: "not_interested", kind: "lead", why: "nothing happened in HighLevel since Jun 10, 2025" });
    expect(p({})).toMatchObject({ stage: "not_interested", why: "no activity recorded in HighLevel" });
    expect(p({ met: daysAgo(6) })).toMatchObject({ stage: "thinking" });
    expect(p({ opp: { stage: "Interviewed", status: "open", at: daysAgo(20) } })).toMatchObject({ stage: "thinking" });
    expect(p({ firstOut: daysAgo(8), lastOut: daysAgo(8) })).toMatchObject({ stage: "contacted" });
    expect(p({ next: daysAgo(-3) })).toMatchObject({ stage: "contacted" });
    expect(p({ booked: daysAgo(20) })).toEqual({ stage: "contacted", kind: "lead", why: "booked a meeting" });
    expect(p({ lastIn: daysAgo(3) })).toEqual({ stage: "new", kind: "lead", why: "reached out, no reply yet" });
    expect(p({ forms: ["Contact Form"] }, { lastActivity: daysAgo(4) })).toEqual({ stage: "new", kind: "lead", why: "no contact from the team yet" });
  });

  it("counts the team's message as contact only when it reached them", () => {
    const base = { direction: "out" as const, purpose: "conversation" as const, at: new Date("2026-11-01T15:00:00Z"), callResult: null };
    const at = "2026-11-01T15:00:00.000Z";
    const f = (o: Partial<Parameters<typeof factsFromMessage>[0]>) => factsFromMessage({ ...base, channel: "sms", status: "sent", ...o } as Parameters<typeof factsFromMessage>[0], false);
    expect(f({})).toEqual({ firstOut: at, lastOut: at });
    expect(f({ status: "failed" })).toEqual({ tried: at });
    expect(f({ channel: "call", callResult: "answered" })).toEqual({ firstOut: at, lastOut: at });
    expect(f({ channel: "call", callResult: "no_answer" })).toEqual({ tried: at });
    // A try alone still brings them over, but they stay New: nobody reached them yet.
    expect(reasonsFor({ tags: [] }, { tried: at })).toEqual(["by_hand"]);
    expect(placement({ tags: [], lastActivity: null }, { tried: new Date().toISOString() }, [], new Date(), (d) => d).stage).toBe("new");
  });

  it("reads a time without an offset on New York's clock, whatever the server's", () => {
    expect(eventTime("2026-12-05 10:00:00")!.toISOString()).toBe("2026-12-05T15:00:00.000Z"); // EST
    expect(eventTime("2026-07-05T10:30:00")!.toISOString()).toBe("2026-07-05T14:30:00.000Z"); // EDT
    expect(eventTime("2026-12-05T10:00:00-05:00")!.toISOString()).toBe("2026-12-05T15:00:00.000Z");
    expect(eventTime(1764946800000)!.toISOString()).toBe(new Date(1764946800000).toISOString());
    expect(eventTime("not a date")).toBeNull();
  });

  it("reads appointments", () => {
    expect(appointmentStatus("noshow")).toBe("no_show");
    expect(appointmentStatus("cancelled")).toBe("canceled");
    expect(appointmentStatus("invalid")).toBe("canceled");
    expect(appointmentStatus("new")).toBe("booked");
    expect(eventTime("2025-07-01T10:00:00-04:00")?.toISOString()).toBe("2025-07-01T14:00:00.000Z");
    expect(eventTime(1751378400000)?.toISOString()).toBe("2025-07-01T14:00:00.000Z");
    expect(eventTime("soon")).toBeNull();
    expect(factsFromEvent({ id: "a", startTime: daysAgo(3), appointmentStatus: "confirmed" }, NOW)).toEqual({ met: daysAgo(3), appt: daysAgo(3) });
    expect(factsFromEvent({ id: "a", startTime: daysAgo(3), appointmentStatus: "noshow" }, NOW)).toEqual({ appt: daysAgo(3) });
    expect(factsFromEvent({ id: "a", startTime: daysAgo(-3), appointmentStatus: "new" }, NOW)).toEqual({ next: daysAgo(-3), appt: daysAgo(-3) });
    expect(factsFromEvent({ id: "a", startTime: daysAgo(-3), appointmentStatus: "cancelled" }, NOW)).toEqual({});
    expect(eventWindows(undefined, NOW)[0].startTime).toBe(Date.parse("2024-01-01T00:00:00Z"));
    expect(eventWindows(daysAgo(1), NOW)).toHaveLength(2);
  });

  it("reads messages: texts, calls and emails, and leaves the rest behind", () => {
    const sms = messageFrom(msg("1", "c", { source: "app", userId: "u1" }))!;
    expect(sms).toMatchObject({ channel: "sms", direction: "out", status: "delivered", purpose: "conversation", bodyText: "Hello", hlUserId: "u1" });
    expect(messageFrom(msg("2", "c", { direction: "inbound" }))).toMatchObject({ status: "received", purpose: "conversation" });
    expect(messageFrom(msg("3", "c", { messageType: "TYPE_CALL", direction: "inbound", meta: { callDuration: "125", callStatus: "completed" } }))).toMatchObject({
      channel: "call",
      callSeconds: 125,
      callResult: "answered",
      bodyText: null,
    });
    expect(messageFrom(msg("4", "c", { messageType: "TYPE_CALL", meta: { callStatus: "no-answer" } }))).toMatchObject({ callResult: "no_answer", status: "delivered" });
    const drip = messageFrom(msg("5", "c", { messageType: "TYPE_EMAIL", source: "workflow", body: "<p>Keep <b>more</b></p>", contentType: "text/html", subject: "Hi" }))!;
    expect(drip).toMatchObject({ purpose: "automated", bodyText: "Keep more", bodyHtml: null, subject: "Hi" });
    const reply = messageFrom(msg("6", "c", { messageType: "TYPE_EMAIL", direction: "inbound", body: "<p>Yes!</p>", contentType: "text/html", from: "Ben <BEN@x.com>" }))!;
    expect(reply).toMatchObject({ bodyHtml: "<p>Yes!</p>", fromAddress: "ben@x.com", fromName: "Ben", isAutoReply: false });
    expect(messageFrom(msg("7", "c", { messageType: "TYPE_EMAIL", direction: "inbound", subject: "Automatic reply: Away" }))!.isAutoReply).toBe(true);
    expect(messageFrom(msg("8", "c", { source: "bulk_actions" }))!.purpose).toBe("marketing");
    expect(messageFrom(msg("9", "c", { status: "undelivered" }))!.status).toBe("failed");
    expect(messageFrom(msg("10", "c", { status: "scheduled" }))).toBeNull();
    expect(messageFrom(msg("11", "c", { messageType: "TYPE_CAMPAIGN_VOICEMAIL" }))).toBeNull();
    expect(messageFrom(msg("12", "c", { messageType: "TYPE_INSTAGRAM" }))).toBeNull();
  });

  it("reads an email's text cleanly", () => {
    expect(tidyText("      Hi ,\r\n\n\n\n   Your appointment\t is   confirmed \n\n\n\u00a0Thanks  ")).toBe("Hi ,\n\nYour appointment is confirmed\n\nThanks");
  });

  it("keeps a form's answers in words, without HighLevel's bookkeeping or any password", () => {
    const ref: Ref = { locationId: "loc1", users: {}, fields: { fpw: { name: "Create your Password", target: { to: "skip" } }, fbio: { name: "Your Bio", target: fieldTarget(FIELDS[1]) } }, stages: {}, calendars: {}, forms: {} };
    const s = makeWorld().submissions[1];
    const { answers, files } = submissionAnswers(s, ref, new Map());
    expect(answers).toEqual([
      { label: "First name", value: "Ann" },
      { label: "Your Bio", value: "Top producer in Queens." },
      { label: "Fphoto", file: { url: PHOTO, name: "ann.jpg" } },
    ]);
    expect(files).toEqual([{ url: PHOTO, label: "Fphoto", name: "ann.jpg" }]);
    expect(JSON.stringify(answers)).not.toContain(PASSWORD);
    expect(submissionAnswers(s, ref, new Map([[PHOTO, "file-1"]])).answers[2]).toEqual({ label: "Fphoto", file: { id: "file-1", name: "ann.jpg" } });
  });
});

// ---------------------------------------------------------------------------------------------

describe("importing", () => {
  let db: Db;
  let world: World;
  let fake: ReturnType<typeof fakeHighLevel>;
  let filesDir: string;
  let deps: ImportDeps;
  const OWNER = "11111111-1111-4111-8111-111111111111";

  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'owner@example.com', 'Marcel', 'owner')", [OWNER]);
    // Gus is already a lead from the website, with a name the team corrected by hand.
    await db.query(
      "insert into spiral.people (full_name, email, origin, stage, edited_fields) values ('Gus Corrected', 'gus@example.com', 'website', 'thinking', '{full_name}')",
    );
    world = makeWorld();
    fake = fakeHighLevel(world);
    filesDir = mkdtempSync(join(tmpdir(), "spiral-files-"));
    deps = {
      db,
      hl: highLevel(fake.fetchFn, { token: "pit-test", locationId: "loc1" }, { minGapMs: 0, sleep: async () => {} }),
      storage: localStorageAt(filesDir),
      timeZone: "America/New_York",
      now: () => NOW,
      retryWait: () => 0,
    };
  });
  afterEach(async () => {
    await db.close();
    rmSync(filesDir, { recursive: true, force: true });
  });

  const runToEnd = async (budget = 60_000) => {
    for (let i = 0; i < 500; i++) {
      const r = await runSlice(deps, budget);
      if (r.status !== "running") return r;
    }
    throw new Error("the run never finished");
  };
  const person = async (email: string) =>
    (await db.query<Record<string, unknown>>("select * from spiral.people where lower(email) = $1", [email]))[0];
  const personByPhone = async (phone: string) => (await db.query<Record<string, unknown>>("select * from spiral.people where phone = $1", [phone]))[0];

  it("previews who would come across, adding HighLevel's opt-outs and nothing else", async () => {
    expect(await startRun(db, "preview", OWNER)).toMatchObject({ ok: true });
    expect(await startRun(db, "import", OWNER)).toEqual({ ok: false, error: "HighLevel is being read right now. Wait for it to finish." });
    expect((await runToEnd()).status).toBe("done");
    const [run] = await db.query<{ counts: Record<string, unknown> }>("select counts from spiral.highlevel_runs");
    expect(run.counts).toMatchObject({
      contacts: 13,
      ownAddresses: 2, // support@ and Manuel (a HighLevel user) are Spiral NY's own
      // ann, ben, cara, gus, hal, ivy, jo (dan's STOP doesn't count, eve stays in the archive, fay has no
      // email or phone, and the vendor only emailed in)
      selected: 7,
      noReach: 1,
      activeOnly: 1,
      alreadyInLeads: 1,
      optOutsAdded: 4, // dan's texts; ivy's email, texts and calls
      reasons: { tag: 2, form: 3, pipeline: 1, reached_out: 1, by_hand: 1, appointment: 2 },
      stages: { signed: 1, contacted: 2, not_interested: 2, thinking: 1 },
    });
    expect(await db.query("select count(*)::int as n from spiral.people")).toEqual([{ n: 1 }]); // only Gus, from before
    expect(await db.query("select channel, address, reason from spiral.suppressions order by channel, address")).toEqual([
      { channel: "call", address: "+19175550109", reason: "imported" },
      { channel: "email", address: "ivy@example.com", reason: "imported" },
      { channel: "sms", address: "+19175550104", reason: "imported" },
      { channel: "sms", address: "+19175550109", reason: "imported" },
    ]);
    const selected = await db.query<{ contact_id: string }>("select contact_id from spiral.highlevel_contacts where cardinality(reasons) > 0 order by contact_id");
    expect(selected.map((r) => r.contact_id)).toEqual(["ann", "ben", "cara", "gus", "hal", "ivy", "jo"]);
  });

  it("keeps every contact in an archive that downloads as a spreadsheet, formulas defused, no password", async () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("+1 917")).toBe("'+1 917");
    expect(csvCell("a, b")).toBe('"a, b"');
    expect(csvCell(["x", "y"])).toBe("x; y");
    expect(csvCell(null)).toBe("");
    await startRun(db, "preview", OWNER);
    await runToEnd();
    const bytes = new Uint8Array(await new Response(archiveCsv(db, 4)).arrayBuffer()); // small pages, to cross page boundaries
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // a byte-order mark, so Excel reads accents right
    const text = new TextDecoder().decode(bytes);
    const lines = text.trim().split("\r\n");
    expect(lines[0]).toBe("HighLevel id,Name,Email,Phone,Tags,Source,State,Opted out of,Added to HighLevel,Last activity,In Spiral OS Leads,Why,Agent License Number,Agent Linkedin,Your Bio");
    expect(lines).toHaveLength(1 + 13);
    expect(lines.find((l) => l.startsWith("ann,"))).toContain(",(917) 555-0101,spiralny agent,");
    expect(lines.find((l) => l.startsWith("ann,"))).toContain("Filled a HighLevel form; Has one of the key tags");
    expect(lines.find((l) => l.startsWith("ivy,"))).toContain("email; texts; calls");
    expect(text).not.toContain(PASSWORD);
  });

  it("brings people over with their history, never stores a password, and only ever reads HighLevel", async () => {
    await startRun(db, "import", OWNER);
    expect((await runToEnd()).status).toBe("done");

    const ann = await person("ann@example.com");
    expect(ann).toMatchObject({ full_name: "Ann Agent", phone: "9175550101", stage: "signed", kind: "agent", origin: "highlevel", license_number: "10401234567", source: "unknown" });
    expect(ann.fields).toEqual({ bio: "Top producer in Queens.", linkedin: "linkedin.com/in/ann" });
    const ben = await person("ben@example.com");
    expect(ben).toMatchObject({ stage: "contacted", license_number: null });
    expect(new Date(ben.first_contacted_at as string).toISOString()).toBe(daysAgo(8));
    expect(await personByPhone("9175550103")).toMatchObject({ stage: "not_interested" });
    expect(await personByPhone("9175550104")).toBeUndefined(); // a STOP reply alone isn't a lead
    expect(await person("eve@example.com")).toBeUndefined();
    expect(await person("hal@example.com")).toMatchObject({ stage: "thinking" });
    expect(await person("ivy@example.com")).toMatchObject({ stage: "not_interested" });
    expect(await person("jo@example.com")).toMatchObject({ stage: "contacted" });
    expect(await person("billing@vendor.example")).toBeUndefined();
    expect(await person("support@spiralny.com")).toBeUndefined();
    expect(await person("manuel@example.com")).toBeUndefined();
    // Gus was already a lead: his stage and the name the team set stay; HighLevel's history joins his record.
    const gus = await person("gus@example.com");
    expect(gus).toMatchObject({ full_name: "Gus Corrected", stage: "thinking", origin: "website" });
    const [gusTag] = await db.query<{ name: string }>("select t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1", [gus.id]);
    expect(gusTag.name).toBe("100% benefits");

    // History lines.
    const events = await db.query<{ data: Record<string, unknown> }>("select data from spiral.lead_events where kind = 'imported' and person_id = $1", [ann.id]);
    expect(events[0].data).toMatchObject({ contactId: "ann", stage: "signed", why: "tagged “spiralny agent” in HighLevel", matched: false });
    const gusEvents = await db.query<{ data: Record<string, unknown> }>("select data from spiral.lead_events where kind = 'imported' and person_id = $1", [gus.id]);
    expect(gusEvents[0].data).toMatchObject({ matched: true, stage: null });

    // Notes, by their author (a HighLevel user with a Spiral OS login is linked to it).
    expect(await db.query("select body, author_id, author_name from spiral.lead_notes where person_id = $1", [ben.id])).toEqual([
      { body: "Called, wants the 100% plan.", author_id: null, author_name: "Manuel Escalona" },
    ]);
    expect(await db.query("select author_id from spiral.lead_notes where person_id = $1", [gus.id])).toEqual([{ author_id: OWNER }]);

    // Messages: texts, calls and emails, read, and the conversation marked done.
    const cara = await personByPhone("9175550103");
    const caraMsgs = await db.query<Record<string, unknown>>(
      "select channel, direction, status, purpose, body_text, body_html, call_seconds, call_result, read_at is not null as read, thread_key from spiral.messages where person_id = $1 order by created_at",
      [cara.id],
    );
    expect(caraMsgs).toEqual([
      { channel: "sms", direction: "in", status: "received", purpose: "conversation", body_text: "Who is this?", body_html: null, call_seconds: null, call_result: null, read: true, thread_key: null },
      { channel: "email", direction: "out", status: "delivered", purpose: "automated", body_text: "100% commission\nKeep more", body_html: null, call_seconds: null, call_result: null, read: false, thread_key: null },
      { channel: "call", direction: "in", status: "received", purpose: "conversation", body_text: null, body_html: null, call_seconds: 125, call_result: "answered", read: true, thread_key: null },
    ]);
    const benMail = await db.query<Record<string, unknown>>("select snippet, body_html, thread_key, sender_id from spiral.messages where person_id = $1 and channel = 'email'", [ben.id]);
    expect(benMail).toEqual([{ snippet: "Thanks Marcel!", body_html: "<p>Thanks Marcel!</p><p>On Tue, Marcel wrote:</p><p>&gt; old</p>", thread_key: null, sender_id: null }]);
    expect(await db.query("select sender_id from spiral.messages where provider_id = 'm-ben-out'")).toEqual([{ sender_id: OWNER }]);
    const done = await db.query<{ n: number }>(
      `select count(*)::int as n from spiral.conversation_state cs
        where cs.done_at >= (select max(created_at) from spiral.messages m where m.person_id = cs.person_id)`,
    );
    expect(done[0].n).toBe(await db.query<{ n: number }>("select count(distinct person_id)::int as n from spiral.messages").then((r) => r[0].n));
    expect(await db.query("select count(*)::int as n from spiral.messages where provider_id in ('m-eve-rvm', 'm-fay-ig', 'm-ivy-sched', 'm-dan-stop')")).toEqual([{ n: 0 }]);
    const [run] = await db.query<{ counts: Record<string, unknown> }>("select counts from spiral.highlevel_runs");
    expect(run.counts).toMatchObject({ peopleNew: 6, peopleMatched: 1, texts: 2, calls: 1, emails: 3, notes: 2, appointments: 1, submissions: 3, files: 3, filesFailed: 1 });
    // The call's recording came through HighLevel's API (never the carrier's address), the texted
    // picture from HighLevel's picture host; a file anywhere else is refused once, not retried.
    expect(
      await db.query(
        `select m.provider_id, a.filename, a.content_type, a.size_bytes from spiral.message_attachments a join spiral.messages m on m.id = a.message_id order by m.provider_id`,
      ),
    ).toEqual([
      { provider_id: "m-ben-out", filename: "pic.jpeg", content_type: "image/jpeg", size_bytes: 5 },
      { provider_id: "m-cara-call", filename: "Call recording.wav", content_type: "audio/x-wav", size_bytes: 3 },
    ]);
    expect(await db.query("select url, attempts, error from spiral.highlevel_file_queue where copied_at is null")).toEqual([
      { url: "https://evil.example.com/x.png", attempts: 99, error: "Not copied: evil.example.com/x.png isn't one of HighLevel's own file addresses." },
    ]);
    expect(fake.calls.some((c) => c.url.hostname === "api.twilio.com" || c.url.hostname === "evil.example.com")).toBe(false);
    expect((run.counts.skipped as Record<string, number>).ringless_voicemail).toBe(1);
    expect((run.counts.skipped as Record<string, number>).instagram).toBe(1);

    // Appointments and forms; the Welcome form's photo is copied and the answer points at the copy.
    const hal = await person("hal@example.com");
    expect(await db.query("select calendar, title, status, location from spiral.appointments where person_id = $1", [hal.id])).toEqual([
      { calendar: "SPiRALNY meetings", title: "Hal x SPiRALNY", status: "confirmed", location: "575 Fifth Avenue" },
    ]);
    const [welcome] = await db.query<{ form_name: string; answers: { label: string; value?: string; file?: { id: string; name: string } }[] }>(
      "select form_name, answers from spiral.highlevel_submissions where id = 's-ann'",
    );
    expect(welcome.form_name).toBe("Welcome Form");
    const photo = welcome.answers.find((a) => a.file)!;
    expect(photo.file).toEqual({ id: expect.any(String), name: "ann.jpg" });
    const [file] = await db.query<{ storage_path: string; content_type: string; size_bytes: number; person_id: string }>("select * from spiral.files where id = $1", [photo.file!.id]);
    expect(file).toMatchObject({ content_type: "image/jpeg", size_bytes: 4, person_id: ann.id });
    expect(await deps.storage!.get(file.storage_path)).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    const [benForm] = await db.query<{ answers: unknown }>("select answers from spiral.highlevel_submissions where id = 's-ben'");
    expect(JSON.stringify(benForm.answers)).not.toMatch(/1\.2\.3\.4|eventData/);

    // The password is nowhere in the database.
    const tables = await db.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'spiral' and table_type = 'BASE TABLE'");
    for (const { table_name } of tables) {
      const [hit] = await db.query<{ n: number }>(`select count(*)::int as n from spiral.${table_name} t where to_jsonb(t)::text like $1`, [`%${PASSWORD}%`]);
      expect(hit.n, `password found in spiral.${table_name}`).toBe(0);
    }
    // Every request was a read.
    expect(fake.calls.every((c) => c.method === "GET" || (c.method === "POST" && c.url.pathname === "/contacts/search"))).toBe(true);
  });

  it("can run again without making a second copy of anything", async () => {
    await startRun(db, "import", OWNER);
    await runToEnd();
    const count = async () =>
      (
        await db.query<Record<string, number>>(
          `select (select count(*)::int from spiral.people) as people, (select count(*)::int from spiral.messages) as messages,
                  (select count(*)::int from spiral.lead_notes) as notes, (select count(*)::int from spiral.appointments) as appts,
                  (select count(*)::int from spiral.highlevel_submissions) as subs, (select count(*)::int from spiral.files) as files,
                  (select count(*)::int from spiral.person_tags) as tags, (select count(*)::int from spiral.lead_events where kind = 'imported') as imported`,
        )
      )[0];
    const before = await count();
    // Long after the first run (a preview from then is no longer fresh), with every slice cut to one step.
    deps.now = () => new Date(NOW.getTime() + 7 * 3600_000);
    await db.query("update spiral.highlevel_runs set finished_at = finished_at - interval '7 hours'");
    // An older copy that took a phone number for Ben's name...
    await db.query("update spiral.people set full_name = '(917) 555-0102' where email = 'ben@example.com'");
    // Meanwhile HighLevel learned that a text didn't arrive after all...
    world.messages.find((m) => m.id === "m-ben-out")!.status = "undelivered";
    // ...and a recording missed the first time (an older rule) is picked up for a call copied before.
    await db.query("delete from spiral.message_attachments where filename like 'Call recording%'");
    await db.query("delete from spiral.files where source_ref like '%/recording'");
    await db.query("delete from spiral.highlevel_file_queue where target->>'label' = 'Call recording'");
    await startRun(db, "import", OWNER);
    expect((await runToEnd(0)).status).toBe("done");
    expect(await count()).toEqual(before);
    expect(await db.query("select status, provider_status from spiral.messages where provider_id = 'm-ben-out'")).toEqual([{ status: "failed", provider_status: "undelivered" }]);
    const [second] = await db.query<{ counts: Record<string, number> }>("select counts from spiral.highlevel_runs order by id desc limit 1");
    expect(second.counts.texts ?? 0).toBe(0); // updated, not counted as new
    expect(second.counts.files).toBe(1);
    expect(await person("ben@example.com")).toMatchObject({ full_name: "Ben Test" }); // ...gets the real name back
    expect(await db.query("select filename from spiral.message_attachments where filename like 'Call recording%'")).toEqual([{ filename: "Call recording.wav" }]);
  });

  it("checks for changes: new leads, new messages, opt-outs both ways", async () => {
    await startRun(db, "import", OWNER);
    await runToEnd();
    expect(await startRun(db, "changes", null)).toMatchObject({ ok: true });
    await runToEnd();

    // Ten minutes later in HighLevel: Eve fills the contact form, Marcel texts Hal, Ivy's DND is lifted,
    // and Ben is texted from HighLevel... while Spiral OS itself recorded a STOP from Ivy's number.
    const later = new Date(NOW.getTime() + 10 * 60_000).toISOString();
    world.submissions.push({ id: "s-eve", contactId: "eve", formId: "f-contact", createdAt: later, others: { email: "eve@example.com" } });
    const eve = world.contacts.find((c) => c.id === "eve")!;
    eve.dateUpdated = later;
    eve.lastActivity = later;
    world.messages.push(msg("m-hal-out", "hal", { source: "app", userId: "u-marcel", body: "See you Thursday", dateAdded: later }));
    world.messages.push(msg("m-ben-in2", "ben", { direction: "inbound", body: "Sounds good", dateAdded: later }));
    const ivy = world.contacts.find((c) => c.id === "ivy")!;
    ivy.dnd = false;
    ivy.dateUpdated = later;
    await db.query("update spiral.suppressions set reason = 'stop' where channel = 'sms' and address = '+19175550109'");

    deps.now = () => new Date(NOW.getTime() + 20 * 60_000);
    expect(await startRun(db, "changes", null)).toMatchObject({ ok: true });
    const end = await runToEnd();
    if (end.status !== "done") throw new Error((await db.query<{ error: string; phase: string }>("select error, phase from spiral.highlevel_runs order by id desc limit 1")).map((r) => `${r.phase}: ${r.error}`)[0]);

    expect(await person("eve@example.com")).toMatchObject({ stage: "new", origin: "highlevel" });
    const hal = await person("hal@example.com");
    expect(await db.query("select body_text, read_at is null as unread from spiral.messages where person_id = $1 and provider_id = 'm-hal-out'", [hal.id])).toEqual([
      { body_text: "See you Thursday", unread: true },
    ]);
    const ben = await person("ben@example.com");
    expect(await db.query("select read_at is not null as read from spiral.messages where provider_id = 'm-ben-in2'")).toEqual([{ read: true }]);
    const [state] = await db.query<{ done: boolean }>(
      "select cs.done_at >= (select max(created_at) from spiral.messages where person_id = $1) as done from spiral.conversation_state cs where person_id = $1",
      [ben.id],
    );
    expect(state.done).toBe(true);
    // The opt-outs HighLevel added come off again; the STOP recorded in Spiral OS stays.
    expect(await db.query("select channel, reason from spiral.suppressions where address in ('ivy@example.com', '+19175550109') order by channel")).toEqual([{ channel: "sms", reason: "stop" }]);
    const ivyRow = await person("ivy@example.com");
    expect(await db.query("select data->>'channel' as channel from spiral.lead_events where person_id = $1 and kind = 'opted_in' order by 1", [ivyRow.id])).toEqual([
      { channel: "call" },
      { channel: "email" },
    ]);
  });

  it("pauses when HighLevel's daily budget runs low, and carries on later", async () => {
    world.dailyRemaining = 1000;
    await startRun(db, "preview", OWNER);
    const first = await runSlice(deps, 60_000);
    expect(first.status).toBe("paused");
    const run = (await currentRun(db))!;
    expect(run.error).toMatch(/daily request limit/);
    expect(await runSlice(deps, 60_000)).toMatchObject({ status: "paused" });
    world.dailyRemaining = 150_000;
    deps.now = () => new Date(NOW.getTime() + 61 * 60_000);
    deps.hl = highLevel(fake.fetchFn, { token: "pit-test", locationId: "loc1" }, { minGapMs: 0, sleep: async () => {} }); // each slice makes its own client
    expect((await runToEnd()).status).toBe("done");
  });

  it("tries a failing step again, and ends the run with the reason after three tries in a row", async () => {
    const flaky: Fetch = async (input, init) => {
      if (/\/notes$/.test(new URL(String(input)).pathname)) throw new Error("socket hang up");
      return fake.fetchFn(input, init);
    };
    deps.hl = highLevel(flaky, { token: "x", locationId: "l" }, { minGapMs: 0, sleep: async () => {} });
    await startRun(db, "import", OWNER);
    const statuses: string[] = [];
    for (let i = 0; i < 40; i++) {
      const r = await runSlice(deps, 60_000);
      statuses.push(r.status);
      if (r.status !== "running") break;
    }
    expect(statuses.at(-1)).toBe("error");
    const [run] = await db.query<{ error: string; phase: string }>("select error, phase from spiral.highlevel_runs order by id desc limit 1");
    expect(run).toEqual({ error: "HighLevel could not be reached: socket hang up", phase: "people" });
    // What came before the failing step stays: the archive and its opt-outs.
    expect((await db.query<{ n: number }>("select count(*)::int as n from spiral.highlevel_contacts"))[0].n).toBe(13);
  });

  it("can be stopped, even in the middle of a slice, and a refused token ends the run with the reason", async () => {
    await startRun(db, "preview", OWNER);
    await stopRun(db);
    expect(await currentRun(db)).toBeNull();
    // Stopped while a slice is working: the slice's next save leaves it stopped.
    await startRun(db, "preview", OWNER);
    const stopping: Fetch = async (input, init) => {
      if (String(input).includes("/contacts/search")) await stopRun(db);
      return fake.fetchFn(input, init);
    };
    const mid = await runSlice({ ...deps, hl: highLevel(stopping, { token: "x", locationId: "l" }, { minGapMs: 0, sleep: async () => {} }) }, 60_000);
    expect(mid.status).toBe("error");
    expect(await currentRun(db)).toBeNull();
    expect((await db.query<{ error: string }>("select error from spiral.highlevel_runs order by id desc limit 1"))[0].error).toBe("Stopped.");
    const refused: Fetch = async () => new Response("{}", { status: 401 });
    await startRun(db, "preview", OWNER);
    const r = await runSlice({ ...deps, hl: highLevel(refused, { token: "x", locationId: "l" }, { minGapMs: 0, sleep: async () => {} }) }, 60_000);
    expect(r.status).toBe("error");
    expect((await db.query<{ error: string }>("select error from spiral.highlevel_runs order by id desc limit 1"))[0].error).toMatch(/refused the token/);
  });
  it("an import that reuses a recent preview checks for changes from the preview's read, so nothing in between is missed", async () => {
    await startRun(db, "preview", OWNER);
    expect((await runToEnd()).status).toBe("done");
    await db.query("update spiral.highlevel_runs set started_at = started_at - interval '3 hours', finished_at = finished_at - interval '3 hours'");
    const [{ started }] = await db.query<{ started: Date }>("select started_at as started from spiral.highlevel_runs");
    // Two hours ago in HighLevel: Zed fills the contact form, Eve opts out of everything.
    const twoHoursAgo = new Date(NOW.getTime() - 2 * 3600_000).toISOString();
    world.contacts.push(contact("zed", { firstName: "Zed", email: "zed@example.com", dateAdded: twoHoursAgo, dateUpdated: twoHoursAgo, lastActivity: twoHoursAgo }));
    world.submissions.push({ id: "s-zed", contactId: "zed", formId: "f-contact", createdAt: twoHoursAgo, others: { email: "zed@example.com" } });
    const eve = world.contacts.find((c) => c.id === "eve")!;
    eve.dnd = true;
    eve.dateUpdated = twoHoursAgo;
    await startRun(db, "import", OWNER);
    expect((await currentRun(db))!.cursor.plan).not.toContain("contacts");
    expect((await runToEnd()).status).toBe("done");
    expect(await readMarker(db, "highlevel_changes_since")).toBe(new Date(started).toISOString());
    await startRun(db, "changes", null);
    expect((await runToEnd()).status).toBe("done");
    expect(await person("zed@example.com")).toMatchObject({ origin: "highlevel" });
    expect(await db.query("select channel from spiral.suppressions where address = 'eve@example.com'")).toEqual([{ channel: "email" }]);
  });

  it("never reuses a preview whose findings a later, stopped read wiped", async () => {
    await startRun(db, "preview", OWNER);
    expect((await runToEnd()).status).toBe("done");
    // A second preview, stopped once its signals phase had cleared every contact's facts.
    await startRun(db, "preview", OWNER);
    for (let i = 0; i < 3; i++) await runSlice(deps, 0);
    await stopRun(db);
    await startRun(db, "import", OWNER);
    expect((await currentRun(db))!.cursor.plan).toContain("contacts");
    expect((await runToEnd()).status).toBe("done");
    expect(await person("hal@example.com")).toMatchObject({ stage: "thinking" });
    expect(await person("ben@example.com")).toMatchObject({ stage: "contacted" });
  });

  it("waits after a file fails to copy instead of giving up at once, and a full read tries again", async () => {
    let outage = true;
    const base = deps.storage!;
    deps.storage = { ...base, put: async (k, b, t) => (outage ? Promise.reject(new Error("Supabase Storage refused the upload (HTTP 503).")) : base.put(k, b, t)) };
    await startRun(db, "import", OWNER);
    expect((await runToEnd()).status).toBe("done");
    const waiting = await db.query<{ attempts: number; later: boolean }>(
      "select attempts, retry_at > now() as later from spiral.highlevel_file_queue where url not like '%evil%' order by url",
    );
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((r) => r.attempts === 1 && r.later)).toBe(true);
    // Storage is back: "Read everything again" copies them (the refused address stays refused).
    outage = false;
    await startRun(db, "import", OWNER, { full: true });
    expect((await runToEnd()).status).toBe("done");
    expect(await db.query("select url from spiral.highlevel_file_queue where copied_at is null")).toEqual([{ url: "https://evil.example.com/x.png" }]);
  });

  it("one record that can't be saved is counted and left behind; the rest come across", async () => {
    world.messages.push(msg("m-ben-nul", "ben", { direction: "inbound", body: "ok\u0000thanks", dateAdded: daysAgo(6) }));
    world.messages.push(msg("m-ben-emoji", "ben", { direction: "inbound", body: "x" + "😀".repeat(80), dateAdded: daysAgo(5) }));
    // Hal's record breaks on the way in (a database refusal nobody foresaw).
    await db.query(`create function spiral.refuse_hal() returns trigger language plpgsql as $$
      begin if new.email = 'hal@example.com' then raise exception 'refused for the test'; end if; return new; end $$`);
    await db.query("create trigger refuse_hal before insert or update on spiral.people for each row execute function spiral.refuse_hal()");
    await startRun(db, "import", OWNER);
    expect((await runToEnd()).status).toBe("done");
    expect(await person("hal@example.com")).toBeUndefined();
    expect(await person("ann@example.com")).toBeTruthy();
    const [run] = await db.query<{ failed: number }>("select (counts->>'failed')::int as failed from spiral.highlevel_runs");
    expect(run.failed).toBe(1);
    const ben = await person("ben@example.com");
    expect(await db.query("select body_text from spiral.messages where person_id = $1 and provider_id in ('m-ben-nul') ", [ben.id])).toEqual([{ body_text: "okthanks" }]);
  });
});
