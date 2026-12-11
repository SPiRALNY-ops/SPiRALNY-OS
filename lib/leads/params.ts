/**
 * The Leads page's state lives in its address (?view=list&plan=90%25…), so a view can be shared and
 * survives a refresh. Read on the server (the page) and built in the browser (the toolbar), always
 * for /leads itself (a lead's own page, /leads/<id>, has none of it).
 */
import { ATTENTION } from "./attention";
import { LEAD_SOURCES, LIST_SORTS, ORIGINS, PLANS, STAGE_KEYS, STATES, type Filters, type ListSort } from "./types";

export type LeadsView = {
  view: "board" | "list";
  filters: Filters;
  sort: ListSort;
  /** How many cards per stage (board) or rows (list) to show; "Show more" raises it. */
  limit: number;
};

export const PAGE_SIZE = 50;
const MAX_LIMIT = 1000;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const pick = <T extends string>(v: string | null, allowed: readonly T[]): T | null => (v && (allowed as readonly string[]).includes(v) ? (v as T) : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseLeadsParams(sp: Record<string, string | string[] | undefined>): LeadsView {
  const assigned = one(sp.assigned);
  const limit = Number(one(sp.limit));
  return {
    view: one(sp.view) === "list" ? "list" : "board",
    filters: {
      q: (one(sp.q) ?? "").slice(0, 100),
      stage: pick(one(sp.stage), STAGE_KEYS),
      plan: pick(one(sp.plan), PLANS),
      source: pick(one(sp.source), LEAD_SOURCES.map((s) => s.key)),
      state: pick(one(sp.state), STATES),
      origin: pick(one(sp.from), ORIGINS.map((o) => o.key)),
      tag: one(sp.tag)?.trim().slice(0, 60) || null,
      assigned: assigned === "me" || assigned === "none" || (assigned && UUID.test(assigned)) ? assigned : null,
      show: pick(one(sp.show), ATTENTION),
    },
    sort: pick(one(sp.sort), LIST_SORTS.map((s) => s.key)) ?? defaultSort(pick(one(sp.show), ATTENTION)),
    limit: Number.isFinite(limit) && limit > PAGE_SIZE ? Math.min(Math.floor(limit), MAX_LIMIT) : PAGE_SIZE,
  };
}

/** The /leads address for a view, leaving out anything at its default. */
export function leadsHref(v: LeadsView, change: Partial<Omit<LeadsView, "filters">> & { filters?: Partial<Filters> } = {}): string {
  const next = { ...v, ...change, filters: { ...v.filters, ...change.filters } };
  // A chip that changes what's shown brings its own order, unless an order was chosen by hand.
  if (change.sort === undefined && v.sort === defaultSort(v.filters.show)) next.sort = defaultSort(next.filters.show);
  const p = new URLSearchParams();
  if (next.view === "list") p.set("view", "list");
  const f = next.filters;
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.stage) p.set("stage", f.stage);
  if (f.plan) p.set("plan", f.plan);
  if (f.source) p.set("source", f.source);
  if (f.state) p.set("state", f.state);
  if (f.origin) p.set("from", f.origin);
  if (f.tag) p.set("tag", f.tag);
  if (f.assigned) p.set("assigned", f.assigned);
  if (f.show) p.set("show", f.show);
  if (next.view === "list" && next.sort !== defaultSort(f.show)) p.set("sort", next.sort);
  if (next.limit > PAGE_SIZE) p.set("limit", String(next.limit));
  const qs = p.toString();
  return qs ? `/leads?${qs}` : "/leads";
}

/** "Tasks due" lists the most overdue first; everything else, the newest. */
export function defaultSort(show: Filters["show"]): ListSort {
  return show === "due" ? "due" : "newest";
}

export const hasFilters = (f: Filters) => Boolean(f.q.trim() || f.plan || f.source || f.state || f.origin || f.tag || f.assigned || f.show);

/**
 * A lead's id from the /leads/<id> segment, or null if it isn't one (a typed or mangled
 * address shows "not in Leads" instead of a database error). The UUID at the end, checked whole.
 */
export function leadIdFrom(segment: string | undefined): string | null {
  const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(decodeURIComponent(segment ?? ""))?.[0];
  return id && UUID.test(id) ? id.toLowerCase() : null;
}
