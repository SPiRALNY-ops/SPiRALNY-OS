"use client";

/**
 * A page with unsaved work (the automation builder) asks before anything takes the person away:
 * links are caught by the page itself; what navigates in code (Quick find, Sign out) goes through
 * `leave`, which hands the way out to the page's "Leave without saving?" instead of going at once.
 */
type Guard = (go: () => void) => void;

let guard: Guard | null = null;

/** Set while the page has unsaved work; the returned function takes it away again. */
export function setLeaveGuard(g: Guard): () => void {
  guard = g;
  return () => {
    if (guard === g) guard = null;
  };
}

/** Goes now, or (with unsaved work on the page) once the person chooses to leave. */
export function leave(go: () => void) {
  if (guard) guard(go);
  else go();
}
