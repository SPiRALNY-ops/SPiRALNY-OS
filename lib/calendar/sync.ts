/**
 * Meetings from Marcel's Google Calendar on the leads they're with. Each read takes only what
 * changed since the last (a sync token); a meeting with someone Spiral OS knows (matched by their
 * email; Spiral NY's own addresses ignored, all-day entries ignored) becomes an appointment on
 * their record, and what happened to it is an event for automations: booked, moved (changed), or
 * canceled (the meeting deleted, or the lead declined).
 *
 * The very first read fills in what's already there and starts nothing. When Google says to read
 * everything again (its 410), the rows are compared and only real changes are events; a meeting
 * still to come that the full read no longer lists was deleted meanwhile, and is canceled. One read at
 * a time (a lease); everything about one meeting is one transaction.
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { OWN_DOMAINS } from "@/lib/highlevel/rules";
import type { CalendarEvent, GoogleCalendar } from "@/lib/sources/google-calendar";
import { acquireLease, readMarker, releaseLease, writeMarker } from "@/lib/sync/lease";

type Tx = Pick<Db, "query">;

const TOKEN = "calendar_sync_token";
/** How far back the first (or a repeated) full read goes. */
export const LOOKBACK_DAYS = 30;

export type CalendarDeps = { db: Db; calendar: GoogleCalendar; calendarId: string; now?: () => Date };
export type CalendarResult = { status: "busy" | "ok" | "resynced"; events: number; booked: number; changed: number; canceled: number; first: boolean };

const own = (email: string) => {
  const domain = email.split("@")[1] ?? "";
  return OWN_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
};

/** Where online meetings happen. Only links to these ever reach a lead as {{appointment_place}}. */
export const MEETING_HOSTS = ["meet.google.com", "zoom.us", "teams.microsoft.com", "teams.live.com", "webex.com", "gotomeeting.com", "whereby.com"];

const meetingUrl = (raw: string | undefined): string | null => {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && MEETING_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) ? u.href : null;
  } catch {
    return null;
  }
};

/**
 * Where the meeting is, as reminders say it: a street address as written, or a link to a known
 * meeting service (Meet, Zoom, Teams…). Any other link in the location is left out, so a reminder
 * from Spiral NY never sends a lead to a site nobody here chose.
 */
export function placeOf(e: CalendarEvent): string | null {
  const video = meetingUrl(e.hangoutLink) ?? meetingUrl(e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri);
  const location = e.location?.trim();
  if (location) {
    const links = location.match(/https?:\/\/[^\s<>"]+/gi) ?? [];
    const linkish = links.length > 0 || /www\.|[a-z0-9-]+\.[a-z]{2,}\/|@/i.test(location);
    if (!linkish) return location.slice(0, 500);
    const meeting = links.map(meetingUrl).find(Boolean);
    if (meeting) return meeting.slice(0, 500);
  }
  return video?.slice(0, 500) ?? null;
}

/**
 * A meeting Marcel (or Spiral NY's team) made, or one he accepted. Anyone can send him an invite
 * and Google adds it to his calendar; such an invite, with a lead's email on it, must not start
 * Spiral NY's reminders to that lead.
 */
export function ourMeeting(e: CalendarEvent): boolean {
  if (e.organizer?.self) return true;
  if (e.organizer?.email && own(e.organizer.email.toLowerCase())) return true;
  return (e.attendees ?? []).some((a) => a.self && (a.organizer || a.responseStatus === "accepted"));
}

type Status = "booked" | "confirmed" | "canceled";
const statusOf = (r: string | undefined): Status => (r === "declined" ? "canceled" : r === "accepted" ? "confirmed" : "booked");

export async function syncCalendar(deps: CalendarDeps): Promise<CalendarResult> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const lease = await acquireLease(db, { key: "calendar_lease", minutes: 3 });
  const out: CalendarResult = { status: "busy", events: 0, booked: 0, changed: 0, canceled: 0, first: false };
  if (!lease) return out;
  out.status = "ok";
  try {
    let token = await readMarker(db, TOKEN);
    out.first = !token;
    // The first read ever only fills in; after that every change counts.
    const starts = !out.first;
    let pageToken: string | undefined;
    // A full read after Google's 410 lists only the meetings that still exist: the ones it no longer
    // has were deleted while the token was stale.
    const stillThere = new Set<string>();
    for (let pages = 0; pages < 200; pages++) {
      const page = await deps.calendar.events(deps.calendarId, token ? { syncToken: token, pageToken } : { timeMin: new Date(now.getTime() - LOOKBACK_DAYS * 86400_000), pageToken });
      if (page === "gone") {
        // Google wants a full read: compare everything, so nothing is lost or reported twice.
        token = null;
        pageToken = undefined;
        out.status = "resynced";
        continue;
      }
      for (const e of page.items ?? []) {
        out.events++;
        if (e.status !== "cancelled") stillThere.add(e.id);
        const r = await db.transaction((tx) => applyEvent(tx, e, starts, now));
        out.booked += r.booked;
        out.changed += r.changed;
        out.canceled += r.canceled;
      }
      if (page.nextPageToken) {
        pageToken = page.nextPageToken;
        continue;
      }
      if (out.status === "resynced") out.canceled += await cancelMissing(db, stillThere, now);
      if (page.nextSyncToken) await writeMarker(db, TOKEN, page.nextSyncToken);
      break;
    }
    return out;
  } finally {
    await releaseLease(db, lease);
  }
}

/** After a complete full read: meetings still to come that the calendar no longer has are canceled. */
async function cancelMissing(db: Db, stillThere: Set<string>, now: Date): Promise<number> {
  const upcoming = await db.query<{ id: string; person_id: string; external_id: string }>(
    "select id, person_id, external_id from spiral.appointments where source = 'google' and status <> 'canceled' and starts_at > $1",
    [now.toISOString()],
  );
  let n = 0;
  for (const a of upcoming) {
    if (stillThere.has(a.external_id.split("|")[0])) continue;
    await db.transaction(async (tx) => {
      const rows = await tx.query("update spiral.appointments set status = 'canceled', updated_at = now() where id = $1 and status <> 'canceled' returning id", [a.id]);
      if (rows.length) await emit(tx, { type: "appointment.canceled", personId: a.person_id, data: { appointmentId: a.id }, at: now });
    });
    n++;
  }
  return n;
}

type Counts = { booked: number; changed: number; canceled: number };

/** One meeting, as it now is in the calendar, onto the appointments of the people in it. */
export async function applyEvent(tx: Tx, e: CalendarEvent, starts: boolean, now: Date): Promise<Counts> {
  const counts: Counts = { booked: 0, changed: 0, canceled: 0 };
  const existing = await tx.query<{ id: string; person_id: string; external_id: string; starts_at: Date | string; status: Status; location: string | null }>(
    "select id, person_id, external_id, starts_at, status, location from spiral.appointments where source = 'google' and external_id like $1 for update",
    [`${e.id.replace(/[\\%_]/g, (c) => `\\${c}`)}|%`],
  );
  const startIso = e.start?.dateTime ? new Date(e.start.dateTime).toISOString() : null;
  const live =
    e.status !== "cancelled" &&
    startIso !== null &&
    e.eventType !== "workingLocation" &&
    e.eventType !== "outOfOffice" &&
    e.eventType !== "focusTime" &&
    ourMeeting(e);
  const seen = new Set<string>();

  if (live) {
    const place = placeOf(e);
    for (const a of e.attendees ?? []) {
      const email = a.email?.trim().toLowerCase();
      // The lead may be the organizer (they invited Marcel, and he accepted): only the calendar's
      // own owner, rooms and Spiral NY's own addresses are left out.
      if (!email || a.self || a.resource || own(email)) continue;
      const [person] = await tx.query<{ id: string }>("select id from spiral.people where lower(email) = $1 order by removed_at nulls first limit 1", [email]);
      if (!person) continue; // only people Spiral OS knows: Marcel's other meetings stay his
      const externalId = `${e.id}|${email}`;
      seen.add(externalId);
      const status = statusOf(a.responseStatus);
      const before = existing.find((x) => x.external_id === externalId);
      // A new row is dated when the meeting was made in Google (not when Spiral OS first read it), so
      // "booked since this run started" means what it says.
      const made = e.created && !Number.isNaN(Date.parse(e.created)) ? new Date(Math.min(Date.parse(e.created), now.getTime())).toISOString() : null;
      const [row] = await tx.query<{ id: string }>(
        `insert into spiral.appointments (person_id, source, external_id, calendar, title, starts_at, ends_at, status, location, created_at)
         values ($1, 'google', $2, 'Google Calendar', $3, $4, $5, $6, $7, coalesce($8::timestamptz, now()))
         on conflict (source, external_id) do update set person_id = excluded.person_id, title = excluded.title, starts_at = excluded.starts_at,
           ends_at = excluded.ends_at, status = excluded.status, location = excluded.location, updated_at = now()
         returning id`,
        [person.id, externalId, e.summary?.slice(0, 300) ?? null, startIso, e.end?.dateTime ? new Date(e.end.dateTime).toISOString() : null, status, place, made],
      );
      // The first read only fills in: its "booked" is history, never a booking that ends a run.
      const data = { appointmentId: row.id, startsAt: startIso, ...(place ? { place } : {}), ...(starts ? {} : { fillIn: true }) };
      const wasActive = before && before.status !== "canceled";
      if (status === "canceled") {
        if (wasActive) {
          await emit(tx, { type: "appointment.canceled", personId: person.id, data: { appointmentId: row.id }, at: now, starts });
          counts.canceled++;
        }
      } else if (!wasActive) {
        // A meeting already over when it's first seen is history, not something to remind about.
        if (Date.parse(startIso!) > now.getTime() || !starts) {
          await emit(tx, { type: "appointment.booked", personId: person.id, data, at: now, starts: starts && Date.parse(startIso!) > now.getTime() });
          counts.booked++;
        }
      } else if (new Date(before!.starts_at).toISOString() !== startIso || (before!.location ?? null) !== place) {
        await emit(tx, { type: "appointment.changed", personId: person.id, data, at: now, starts });
        counts.changed++;
      }
    }
  }

  // Everyone no longer in it (or the whole meeting deleted): canceled for them.
  for (const x of existing) {
    if (seen.has(x.external_id) || x.status === "canceled") continue;
    await tx.query("update spiral.appointments set status = 'canceled', updated_at = now() where id = $1", [x.id]);
    await emit(tx, { type: "appointment.canceled", personId: x.person_id, data: { appointmentId: x.id }, at: now, starts });
    counts.canceled++;
  }
  return counts;
}
