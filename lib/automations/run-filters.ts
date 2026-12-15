/**
 * How "Who's been through it" sorts runs: in progress, reached the goal ("Sent the documents back"),
 * went through every step without it ("Nothing back after 10 days"), stopped early, failed. The same
 * rule in words here and in SQL (`RUN_FILTER_SQL`, in queries.ts). Client-safe.
 */
import { goalWords, type Goal } from "./definition";

export const RUN_FILTERS = ["all", "active", "reached", "finished", "stopped", "failed"] as const;
export type RunFilter = (typeof RUN_FILTERS)[number];
export type RunTotals = Record<RunFilter, number>;
/** Runs loaded at a time ("Show 50 more"). */
export const RUN_PAGE = 50;

/**
 * Which group a run is in. A run that reached its goal is "done" with the goal's words as its reason;
 * one that went through every step is "done" with none.
 */
export function runGroup(r: { status: string; reason: string | null }): Exclude<RunFilter, "all"> {
  if (r.status === "active") return "active";
  if (r.status === "done") return r.reason ? "reached" : "finished";
  if (r.status === "failed") return "failed";
  return "stopped";
}

/** A group's name, in the automation's own words when it has a goal. */
export function runGroupWords(f: RunFilter, goal: Goal | null | undefined): string {
  const g = goal ? goalWords(goal) : null;
  switch (f) {
    case "all":
      return "Everyone";
    case "active":
      return "In progress";
    case "reached":
      return g?.reached ?? "Reached the goal";
    case "finished":
      return g?.notReached ?? "Finished";
    case "stopped":
      return "Stopped early";
    case "failed":
      return "Failed";
  }
}

/** What a run did last, in its own words (an email, a text, a task), skipping waits and checks. */
export function lastAction(log: { kind: string; detail: string }[]): string | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const l = log[i];
    if (l.kind === "sent" || l.kind === "would_send" || l.kind === "skipped" || l.kind === "missed") return l.detail;
    if (l.kind === "step" && !l.detail.startsWith("Checked")) return l.detail;
  }
  return null;
}
