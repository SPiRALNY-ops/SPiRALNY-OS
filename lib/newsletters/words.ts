/**
 * Where a newsletter is at and how it went, in plain words, for the list and its own page (worked
 * out on the server, so "today" means New York's today).
 */
import { momentIn } from "@/lib/leads/moment";
import type { NewsletterRow, Stats } from "./store";

const n = (x: number) => x.toLocaleString("en-US");
const people = (x: number) => `${n(x)} ${x === 1 ? "person" : "people"}`;

/** "1,204 got it; 3 replied and 2 unsubscribed." (counts that are 0 are left out). */
export function resultLine(s: Stats): string {
  const after = [s.replied ? `${n(s.replied)} replied` : null, s.unsubscribed ? `${n(s.unsubscribed)} unsubscribed` : null].filter(Boolean);
  const got = s.sent === 0 ? "Nobody has it yet" : `${people(s.sent)} got it`;
  return `${got}${after.length ? `; ${after.join(" and ")}` : ""}.`;
}

export type Described = { when: string; result: string | null; progress: number | null };

export function describe(r: NewsletterRow, timeZone: string, now: Date): Described {
  // Mid-sentence, so "Sent yesterday, 5:17 PM", never "Sent Yesterday".
  const at = (iso: string | null) => (iso ? momentIn(new Date(iso), timeZone, now).replace(/^(Today|Tomorrow|Yesterday)\b/, (w) => w.toLowerCase()) : "");
  const s = r.stats;
  switch (r.status) {
    case "draft":
      return { when: "Draft", result: `Last saved ${at(r.updatedAt)}${r.updatedBy ? ` by ${r.updatedBy.split(/\s+/)[0]}` : ""}.`, progress: null };
    case "scheduled":
      return { when: `Goes out ${at(r.sendAt)}`, result: null, progress: null };
    case "sending": {
      const done = s.total - s.going;
      return { when: "Going out", result: `${n(s.sent)} of ${n(s.total)} sent so far.`, progress: s.total ? done / s.total : 0 };
    }
    case "sent":
      return { when: `Sent ${at(r.startedAt)}`, result: s.total ? resultLine(s) : "Nobody matched when it started.", progress: null };
    case "stopped":
      return { when: `Stopped ${at(r.finishedAt)}`, result: r.startedAt ? resultLine(s) : "Before it started, so nobody got it.", progress: null };
    case "missed":
      return { when: "Not sent", result: "It couldn't start within a day of its time.", progress: null };
  }
}
