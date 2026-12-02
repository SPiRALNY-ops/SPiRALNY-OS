/**
 * The Inbox's state lives in its address (?f=unread&mine=1&q=jane), so a view survives a refresh
 * and opening a conversation keeps the list as it was.
 */
import { INBOX_FILTERS, type InboxFilter } from "./view";

export type InboxView = { filter: InboxFilter; mine: boolean; q: string };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export function parseInboxParams(sp: Record<string, string | string[] | undefined>): InboxView {
  const f = one(sp.f);
  return {
    filter: INBOX_FILTERS.some((x) => x.key === f) ? (f as InboxFilter) : "open",
    mine: one(sp.mine) === "1",
    q: (one(sp.q) ?? "").trim().slice(0, 100),
  };
}

/** The query string for a view ("" for the default), with one thing changed. */
export function inboxQuery(view: InboxView, change: Partial<InboxView> = {}): string {
  const v = { ...view, ...change };
  const params = new URLSearchParams();
  if (v.filter !== "open") params.set("f", v.filter);
  if (v.mine) params.set("mine", "1");
  if (v.q) params.set("q", v.q);
  const s = params.toString();
  return s ? `?${s}` : "";
}
