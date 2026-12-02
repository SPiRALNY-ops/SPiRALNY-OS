"use client";

/**
 * "← Leads" on a lead's page goes back to the board exactly as it was left: the board remembers its
 * address (filters, search, list or board) for this tab, and opening a lead from it notes which lead,
 * so going back is a real Back (the scroll position comes too). A lead opened from a shared link
 * goes to the last board view instead, or plain /leads.
 */
const VIEW = "spiral:leads-view";
const OPENED = "spiral:leads-opened";

function store(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function rememberBoard(href: string) {
  store()?.setItem(VIEW, href);
}

export function lastBoard(): string {
  const v = store()?.getItem(VIEW);
  return v && v.startsWith("/leads") ? v : "/leads";
}

export function markOpened(personId: string) {
  store()?.setItem(OPENED, personId);
}

export function openedFromBoard(personId: string): boolean {
  return store()?.getItem(OPENED) === personId;
}
