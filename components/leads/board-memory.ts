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

/**
 * Whether this lead was just opened from the board; reading it clears the note, so a later visit from
 * somewhere else (Onboarding, Opt-outs…) doesn't go "back" to that page.
 */
export function takeOpened(personId: string): boolean {
  const s = store();
  if (s?.getItem(OPENED) !== personId) return false;
  s.removeItem(OPENED);
  return true;
}
