/**
 * HighLevel (LeadConnector) API 2.0, read-only, over plain fetch. Spiral OS copies Spiral NY's
 * leads out of HighLevel before the subscription is cancelled and must never change anything
 * there, so this client can only send GET requests, plus POST /contacts/search (the documented
 * contact search; it reads, scope contacts.readonly). Anything else throws before a request leaves.
 *
 * From HighLevel's OpenAPI specs (github.com/GoHighLevel/highlevel-api-docs, apps/*.json) and the
 * API reference (marketplace.gohighlevel.com/docs):
 *  - Auth: "Authorization: Bearer <Private Integration token>" plus a Version header per endpoint:
 *    2021-07-28 for contacts, forms, opportunities, locations and users; 2021-04-15 for
 *    conversations and calendars.
 *  - POST /contacts/search: { locationId, pageLimit (at most 500), searchAfter, filters, sort }.
 *    Past 10,000 results only searchAfter pages: send the last contact's searchAfter unchanged;
 *    an empty page is the end. Changes since a time: filter dateUpdated "range" gte, sort
 *    dateUpdated asc, start each window a little earlier than the last and de-duplicate by id.
 *  - GET /contacts/{contactId}/notes -> { notes: [{ id, body, userId, dateAdded }] }.
 *  - GET /conversations/messages/export: locationId, contactId, channel (Call | SMS | Email |
 *    WhatsApp | Instagram | Facebook; without it every non-email type, activity lines included),
 *    limit 10-500, cursor, sortBy, sortOrder, startDate -> { messages, nextCursor, total }.
 *  - GET /forms/ and GET /forms/submissions: locationId, page, limit (max 100), startAt.
 *  - GET /opportunities/search: location_id, status (all), page, limit. GET /opportunities/pipelines.
 *  - GET /calendars/ and GET /calendars/events: locationId, calendarId, startTime and endTime in
 *    epoch milliseconds.
 *  - GET /locations/{locationId}/customFields?model=contact, GET /users/?locationId=.
 *  - Rate limits (docs/other/rate-limits): 100 requests per 10 seconds per integration and
 *    200,000 a day per sub-account, shared by all its Private Integration tokens; 429 when over,
 *    and X-RateLimit-* headers on every answer. We send at most 8 a second, wait out a 429, and
 *    stop when fewer than DAILY_RESERVE requests are left today.
 */
import { HttpError, type Fetch } from "./http";

const API = "https://services.leadconnectorhq.com";
/** Leave this much of the day's budget for whatever else reads HighLevel today. */
export const DAILY_RESERVE = 20_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

export type HighLevelConfig = { token: string; locationId: string };

/** A request this client won't make (anything that could change HighLevel). */
export class HighLevelRefused extends Error {
  constructor(what: string, why: "write" | "address" = "write") {
    super(
      why === "write"
        ? `Refused: ${what} is not a read. Spiral OS never changes anything in HighLevel.`
        : `Not copied: ${what} isn't one of HighLevel's own file addresses.`,
    );
    this.name = "HighLevelRefused";
  }
}
/** The token was refused (revoked, or missing a scope). */
export class HighLevelAuthError extends Error {
  constructor(readonly status: number, body: string) {
    super(status === 401 ? "HighLevel refused the token (it may have been revoked)." : `HighLevel refused the request (HTTP ${status}): ${body.slice(0, 200)}`);
    this.name = "HighLevelAuthError";
  }
}
/** Today's request budget is nearly spent; carry on tomorrow. */
export class HighLevelBudgetError extends Error {
  constructor(
    readonly remaining: number,
    /** How long until HighLevel's daily window resets, when it said. */
    readonly resetInMs: number | null = null,
  ) {
    super(`HighLevel's daily request limit is nearly used up (${remaining} left); the import continues when it resets.`);
    this.name = "HighLevelBudgetError";
  }
}

// The fields Spiral OS reads. HighLevel sends more; anything not named here is never kept.
export type HlDndSetting = { status?: "active" | "inactive" | "permanent" | string; message?: string; code?: string };
export type HlContact = {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  tags?: string[];
  dnd?: boolean;
  dndSettings?: Partial<Record<"Call" | "Email" | "SMS" | "WhatsApp" | "GMB" | "FB", HlDndSetting>>;
  source?: string | null;
  state?: string | null;
  timezone?: string | null;
  assignedTo?: string | null;
  dateAdded?: string;
  dateUpdated?: string;
  lastActivity?: string | null;
  customFields?: { id: string; value?: unknown }[];
  searchAfter?: unknown[];
};
export type HlNote = { id: string; body?: string | null; userId?: string | null; dateAdded?: string };
export type HlMessage = {
  id: string;
  messageType?: string;
  direction?: "inbound" | "outbound" | string;
  status?: string | null;
  contactId?: string;
  conversationId?: string;
  dateAdded?: string;
  body?: string | null;
  contentType?: string | null;
  source?: string | null;
  userId?: string | null;
  attachments?: string[];
  meta?: { callDuration?: string | number | null; callStatus?: string | null; email?: { messageIds?: string[]; subject?: string } | null } | null;
  // Email messages carry these at the top level in the export.
  subject?: string | null;
  from?: string | null;
  to?: string[] | string | null;
  threadId?: string | null;
};
export type HlSubmission = { id: string; contactId?: string | null; formId?: string; name?: string | null; email?: string | null; createdAt?: string; others?: Record<string, unknown> };
export type HlOpportunity = {
  id: string;
  contactId?: string;
  pipelineId?: string;
  pipelineStageId?: string;
  status?: string;
  name?: string | null;
  createdAt?: string;
  updatedAt?: string;
  lastStageChangeAt?: string | null;
  /** When it was marked won, lost or abandoned (HighLevel's opportunities spec). */
  lastStatusChangeAt?: string | null;
};
export type HlPipeline = { id: string; name: string; stages: { id: string; name: string }[] };
export type HlCalendar = { id: string; name: string };
export type HlEvent = {
  id: string;
  calendarId?: string;
  contactId?: string | null;
  title?: string | null;
  appointmentStatus?: string | null;
  startTime?: string | number;
  endTime?: string | number;
  address?: string | null;
  notes?: string | null;
  description?: string | null;
  deleted?: boolean;
  dateUpdated?: string;
  assignedUserId?: string | null;
};
export type HlCustomField = { id: string; name: string; fieldKey?: string; dataType?: string; picklistOptions?: string[]; documentType?: string; model?: string };
export type HlUser = { id: string; name?: string | null; firstName?: string | null; lastName?: string | null; email?: string | null; deleted?: boolean };
export type HlForm = { id: string; name: string };

const V_2021_07 = "2021-07-28";
const V_2021_04 = "2021-04-15";

/** The one POST that reads. Kept as an exact path so nothing else can slip through. */
const READ_ONLY_POSTS = new Set(["/contacts/search"]);

/**
 * Where HighLevel keeps files (form uploads, media, texted pictures), each with the paths it uses;
 * the token is only ever sent to its own API host. A call's recording is read through the API
 * (`recordingUrl`), never from the phone carrier's address HighLevel stores with the call.
 */
const FILE_HOSTS: Record<string, RegExp> = {
  "services.leadconnectorhq.com": /^\/(documents\/download\/|conversations\/messages\/[^/]+\/locations\/[^/]+\/recording$|files\/)/,
  "files.leadconnectorhq.com": /^\//,
  "images.leadconnectorhq.com": /^\//,
  "assets.cdn.filesafe.space": /^\//,
  "storage.googleapis.com": /^\/msgsndr\//,
  "static-assets.internal.usercontent.site": /^\/conversations-assets\//,
};

/** The API address of a call's recording (GET .../recording, scope conversations/message.readonly). */
export const recordingUrl = (locationId: string, messageId: string) =>
  `${API}/conversations/messages/${encodeURIComponent(messageId)}/locations/${encodeURIComponent(locationId)}/recording`;

export type HighLevelOptions = {
  /** Smallest gap between two requests (ms); 125 = 8 a second, well under 100 per 10 s. */
  minGapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Stop when fewer than this many requests are left today. */
  dailyReserve?: number;
  timeoutMs?: number;
};

export type HighLevelClient = ReturnType<typeof highLevel>;

export function highLevel(fetchFn: Fetch, cfg: HighLevelConfig, opts: HighLevelOptions = {}) {
  const minGap = opts.minGapMs ?? 125;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const reserve = opts.dailyReserve ?? DAILY_RESERVE;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  let last = -Infinity;
  let dailyRemaining: number | null = null;
  let dailyResetAt: number | null = null;
  let requests = 0;

  /** Each request takes the next free slot, so requests made side by side never burst past the limit. */
  async function pace() {
    const slot = Math.max(now(), last + minGap);
    last = slot;
    const wait = slot - now();
    if (wait > 0) await sleep(wait);
  }

  async function call<T>(method: "GET" | "POST", path: string, o: { query?: Record<string, unknown>; body?: unknown; version: string }): Promise<T> {
    if (method !== "GET" && !(method === "POST" && READ_ONLY_POSTS.has(path))) throw new HighLevelRefused(`${method} ${path}`);
    if (dailyRemaining !== null && dailyRemaining < reserve) {
      // The day's window has reset since HighLevel last said: ask again.
      if (dailyResetAt !== null && now() >= dailyResetAt) dailyRemaining = null;
      else throw new HighLevelBudgetError(dailyRemaining, dailyResetAt === null ? null : dailyResetAt - now());
    }
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { authorization: `Bearer ${cfg.token}`, version: o.version, accept: "application/json" };
    if (o.body !== undefined) headers["content-type"] = "application/json";

    for (let attempt = 0; ; attempt++) {
      await pace();
      let res: Response;
      try {
        requests++;
        // Never follow a redirect: a POST /contacts/search must only ever reach that exact address.
        res = await fetchFn(url.toString(), { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
      } catch (error) {
        if (attempt >= 3) throw new Error(`HighLevel could not be reached: ${(error as Error).message}`);
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      const left = Number(res.headers.get("x-ratelimit-daily-remaining"));
      if (res.headers.has("x-ratelimit-daily-remaining") && Number.isFinite(left)) dailyRemaining = left;
      const reset = Number(res.headers.get("x-ratelimit-daily-reset"));
      dailyResetAt = res.headers.has("x-ratelimit-daily-reset") && Number.isFinite(reset) ? now() + reset : now() + 60 * 60_000;
      if (res.ok) {
        const text = await res.text();
        return (text ? cleanStrings(JSON.parse(text)) : {}) as T;
      }
      const text = await res.text().catch(() => "");
      if (res.status === 401 || res.status === 403) throw new HighLevelAuthError(res.status, text);
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        // A 429 doesn't count against either limit; wait for the burst window to end.
        const retryAfter = Number(res.headers.get("retry-after"));
        const interval = Number(res.headers.get("x-ratelimit-interval-milliseconds"));
        const wait =
          res.status === 429
            ? Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : Number.isFinite(interval) && interval > 0
                ? interval
                : 10_000
            : 1000 * 2 ** attempt;
        await sleep(Math.min(wait, 60_000));
        continue;
      }
      throw new HttpError("HighLevel", res.status, text);
    }
  }

  const loc = cfg.locationId;
  return {
    /** The sub-account this client reads. */
    locationId: loc,
    /** How many requests HighLevel says are left today (null until the first answer). */
    budget: () => ({ dailyRemaining, requests }),

    searchContacts: (q: { searchAfter?: unknown[]; pageLimit?: number; filters?: unknown[]; sort?: { field: string; direction: "asc" | "desc" }[] }) =>
      call<{ contacts?: HlContact[]; total?: number }>("POST", "/contacts/search", {
        version: V_2021_07,
        body: {
          locationId: loc,
          pageLimit: Math.min(q.pageLimit ?? 500, 500),
          ...(q.searchAfter?.length ? { searchAfter: q.searchAfter } : {}),
          ...(q.filters?.length ? { filters: q.filters } : {}),
          ...(q.sort?.length ? { sort: q.sort } : {}),
        },
      }).then((r) => ({ contacts: r.contacts ?? [], total: r.total ?? 0 })),

    notes: (contactId: string) =>
      call<{ notes?: HlNote[] }>("GET", `/contacts/${encodeURIComponent(contactId)}/notes`, { version: V_2021_07 }).then((r) => r.notes ?? []),

    exportMessages: (q: { contactId?: string; channel?: "Call" | "SMS" | "Email" | "WhatsApp" | "Instagram" | "Facebook"; cursor?: string | null; limit?: number; startDate?: string; sortBy?: "createdAt" | "updatedAt"; sortOrder?: "asc" | "desc" }) =>
      call<{ messages?: HlMessage[]; nextCursor?: string | null; total?: number }>("GET", "/conversations/messages/export", {
        version: V_2021_04,
        query: { locationId: loc, contactId: q.contactId, channel: q.channel, cursor: q.cursor, limit: Math.max(10, Math.min(q.limit ?? 100, 500)), startDate: q.startDate, sortBy: q.sortBy, sortOrder: q.sortOrder },
      }).then((r) => ({ messages: r.messages ?? [], nextCursor: r.nextCursor || null, total: r.total ?? 0 })),

    forms: () => call<{ forms?: HlForm[] }>("GET", "/forms/", { version: V_2021_07, query: { locationId: loc, limit: 50 } }).then((r) => r.forms ?? []),

    formSubmissions: (q: { page: number; limit?: number; startAt?: string }) =>
      call<{ submissions?: HlSubmission[]; meta?: { total?: number; nextPage?: number | null } }>("GET", "/forms/submissions", {
        version: V_2021_07,
        query: { locationId: loc, page: q.page, limit: Math.min(q.limit ?? 100, 100), startAt: q.startAt },
      }).then((r) => ({ submissions: r.submissions ?? [], total: r.meta?.total ?? 0, nextPage: r.meta?.nextPage ?? null })),

    opportunities: (q: { page: number; limit?: number }) =>
      call<{ opportunities?: HlOpportunity[]; meta?: { total?: number } }>("GET", "/opportunities/search", {
        version: V_2021_07,
        query: { location_id: loc, status: "all", page: q.page, limit: Math.min(q.limit ?? 100, 100) },
      }).then((r) => ({ opportunities: r.opportunities ?? [], total: r.meta?.total ?? 0 })),

    pipelines: () =>
      call<{ pipelines?: HlPipeline[] }>("GET", "/opportunities/pipelines", { version: V_2021_07, query: { locationId: loc } }).then((r) => r.pipelines ?? []),

    calendars: () => call<{ calendars?: HlCalendar[] }>("GET", "/calendars/", { version: V_2021_04, query: { locationId: loc } }).then((r) => r.calendars ?? []),

    calendarEvents: (q: { calendarId: string; startTime: number; endTime: number }) =>
      call<{ events?: HlEvent[] }>("GET", "/calendars/events", {
        version: V_2021_04,
        query: { locationId: loc, calendarId: q.calendarId, startTime: q.startTime, endTime: q.endTime },
      }).then((r) => r.events ?? []),

    customFields: () =>
      call<{ customFields?: HlCustomField[] }>("GET", `/locations/${encodeURIComponent(loc)}/customFields`, { version: V_2021_07, query: { model: "contact" } }).then(
        (r) => r.customFields ?? [],
      ),

    users: () => call<{ users?: HlUser[] }>("GET", "/users/", { version: V_2021_07, query: { locationId: loc } }).then((r) => r.users ?? []),

    /**
     * A file HighLevel stores (a form's photo upload, a media file). Only its own hosts, only GET,
     * at most 25 MB; the token goes only to HighLevel's API host.
     */
    async file(raw: string): Promise<{ bytes: Uint8Array; contentType: string; filename: string | null }> {
      const check = (url: URL) => {
        if (url.protocol !== "https:" || !FILE_HOSTS[url.hostname]?.test(url.pathname))
          throw new HighLevelRefused(`${url.hostname}${url.pathname.split("/").slice(0, 2).join("/")}`, "address");
      };
      let url = new URL(raw);
      check(url);
      await pace();
      requests++;
      // Redirects are followed by hand, each new address checked like the first, so a file can only
      // ever come from HighLevel's own hosts (and the token only ever goes to its API host).
      let res: Response;
      for (let hop = 0; ; hop++) {
        const api = url.hostname === "services.leadconnectorhq.com";
        res = await fetchFn(url.toString(), {
          method: "GET",
          headers: api ? { authorization: `Bearer ${cfg.token}`, version: url.pathname.startsWith("/conversations/") ? V_2021_04 : V_2021_07 } : {},
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (!location) break;
        if (hop >= 3) throw new HttpError("HighLevel", res.status, "Too many redirects.");
        await res.body?.cancel().catch(() => undefined);
        url = new URL(location, url);
        check(url);
      }
      // One file HighLevel won't hand over is that file's problem, not a reason to stop the import.
      if (!res.ok) throw new HttpError("HighLevel", res.status, "");
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) throw new Error("That file is over 25 MB.");
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("That file is over 25 MB.");
      const disposition = res.headers.get("content-disposition") ?? "";
      return { bytes, contentType: (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim(), filename: dispositionName(disposition) };
    },
  };
}

/**
 * Every string HighLevel sends, made safe to store: no NUL characters (Postgres refuses them in text)
 * and no half of an emoji (a lone surrogate, which JSON in Postgres refuses).
 */
export function cleanStrings<T>(v: T): T {
  if (typeof v === "string") return v.replace(/\u0000/g, "").toWellFormed() as T;
  if (Array.isArray(v)) return v.map(cleanStrings) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanStrings(x)])) as T;
  return v;
}

/**
 * The file's name from a Content-Disposition header (RFC 6266): `filename*=UTF-8''…` is
 * percent-encoded; a plain `filename="…"` is taken as written ("100% Benefits.pdf" stays so).
 * Path parts and control characters are dropped.
 */
export function dispositionName(header: string): string | null {
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)?'[^']*'([^;]+)/.exec(header)?.[1];
  let name: string | null = null;
  if (star) {
    try {
      name = decodeURIComponent(star.trim().replace(/^"|"$/g, ""));
    } catch {
      name = null;
    }
  }
  if (!name) name = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header)?.slice(1).find((x) => x !== undefined)?.replace(/\\(.)/g, "$1").trim() ?? null;
  const clean = name?.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return clean || null;
}
