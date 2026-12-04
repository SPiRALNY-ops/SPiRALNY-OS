// Copied from lib/highlevel/highlevel.test.ts: a fake HighLevel for the review's tests.
import type { Fetch } from "@/lib/sources/http";
import type { HlContact, HlCustomField, HlEvent, HlMessage, HlNote, HlOpportunity, HlSubmission } from "@/lib/sources/highlevel";
// fixed date here would make the change check's window depend on when the tests run.
export const NOW = new Date(Math.floor(Date.now() / 60_000) * 60_000);
export const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
export const label = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }).format(new Date(iso));

// ---------------------------------------------------------------------------------------------
// A fake HighLevel

export type World = {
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

export function fakeHighLevel(world: World) {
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
      // One channel when asked for (Email, SMS, Call), as HighLevel filters; else everything but email.
      const only: Record<string, string> = { Email: "TYPE_EMAIL", SMS: "TYPE_SMS", Call: "TYPE_CALL" };
      const channel = q.get("channel");
      let list = world.messages.filter((m) => (channel ? m.messageType === only[channel] : m.messageType !== "TYPE_EMAIL"));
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

export const PASSWORD = "hunter2-Secret!";
export const FIELDS: HlCustomField[] = [
  { id: "fpw", name: "Create your Password", fieldKey: "contact.create_your_password", dataType: "TEXT" },
  { id: "fbio", name: "Your Bio", fieldKey: "contact.your_bio", dataType: "LARGE_TEXT" },
  { id: "flic", name: "Agent License Number", fieldKey: "contact.agent_license_number", dataType: "TEXT" },
  { id: "ftitle", name: "Agent Title", fieldKey: "contact.agent_title", dataType: "TEXT" },
  { id: "fli", name: "Agent Linkedin", fieldKey: "contact.agent_linkedin", dataType: "TEXT" },
  { id: "fphoto", name: "Upload your Professional Photo", fieldKey: "contact.upload_your_professional_photo", dataType: "FILE_UPLOAD" },
];

export const contact = (id: string, over: Partial<HlContact>): HlContact => ({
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
export const msg = (id: string, contactId: string, over: Partial<HlMessage>): HlMessage => ({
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


// ---- Review harness -----------------------------------------------------------------------
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { highLevel } from "@/lib/sources/highlevel";
import { localStorageAt } from "@/lib/storage";
import { runSlice, type ImportDeps } from "@/lib/highlevel/run";

export const OWNER = "11111111-1111-4111-8111-111111111111";

export function emptyWorld(): World {
  return { users: [{ id: "u-marcel", name: "Marcel Bellucci", email: "owner@example.com" }], fields: FIELDS, contacts: [], notes: {}, messages: [], submissions: [], opportunities: [], events: [], files: {} };
}

export async function setup(world: World) {
  const db: Db = await openPglite();
  await runMigrations(db, { local: true });
  await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'owner@example.com', 'Marcel', 'owner')", [OWNER]);
  const fake = fakeHighLevel(world);
  const filesDir = mkdtempSync(join(tmpdir(), "review-files-"));
  const deps: ImportDeps = {
    db,
    hl: highLevel(fake.fetchFn, { token: "pit-test", locationId: "loc1" }, { minGapMs: 0, sleep: async () => {} }),
    storage: localStorageAt(filesDir),
    timeZone: "America/New_York",
    now: () => NOW,
    retryWait: () => 0,
  };
  const runToEnd = async (budget = 60_000) => {
    for (let i = 0; i < 500; i++) {
      const r = await runSlice(deps, budget);
      if (r.status !== "running") {
        if (r.status !== "done") {
          const [row] = await db.query<{ error: string; phase: string }>("select error, phase from spiral.highlevel_runs order by id desc limit 1");
          throw new Error(`run ended ${r.status}: ${row?.phase}: ${row?.error}`);
        }
        return r;
      }
    }
    throw new Error("the run never finished");
  };
  return { db, fake, deps, runToEnd, filesDir };
}
