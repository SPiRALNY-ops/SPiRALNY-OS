/**
 * Dates for Leads, worded the same on the server and in the browser. Days are New York calendar
 * days ("YYYY-MM-DD"), so a task due today never reads as due yesterday in the evening.
 */
import { todayIn } from "@/lib/analytics/range";
import { PLAN_LABELS, sourceLabel, type LeadCard } from "./types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const utc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

/** Whole calendar days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

/**
 * "Today", "Tomorrow", "Yesterday", "Thu, Dec 3", or "Dec 3, 2025" outside this year. `weekday: false`
 * for a column of dates (when they came in), so recent days read like the rest: "Dec 3".
 */
export function dayLabel(day: string, today: string, { weekday = true }: { weekday?: boolean } = {}): string {
  const diff = daysBetween(today, day);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  const d = new Date(utc(day));
  const md = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  if (day.slice(0, 4) !== today.slice(0, 4)) return `${md}, ${day.slice(0, 4)}`;
  return weekday && Math.abs(diff) <= 6 ? `${WEEKDAYS[d.getUTCDay()]}, ${md}` : md;
}

/**
 * A day ("2026-12-05") in words with its weekday, "Fri, Dec 5" ("Fri, Dec 5, 2027" in another year),
 * so a date field's choice reads the same whatever the browser's own date format.
 */
export function dayInWords(day: string, today: string): string {
  const d = new Date(utc(day));
  const words = `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return day.slice(0, 4) === today.slice(0, 4) ? words : `${words}, ${day.slice(0, 4)}`;
}

/** "16:00" as "4:00 PM" (a task's time of day, already New York's). */
export function timeOfDay(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * When a task is due, against New York's day and (for a time) the time now there: "Due today",
 * "Due today, 4:00 PM", "Overdue since 9:00 AM", "Overdue since Mon, Nov 30", "Due Thu, Dec 3, 4:00 PM".
 */
export function dueLabel(dueOn: string | null, today: string, dueTime: string | null = null, nowTime: string | null = null): string {
  if (!dueOn) return "No due date";
  const at = dueTime ? `, ${timeOfDay(dueTime)}` : "";
  if (dueOn < today) return `Overdue since ${dayLabel(dueOn, today).replace(/^Yesterday$/, "yesterday")}`;
  if (dueOn === today && dueTime && nowTime && dueTime.slice(0, 5) <= nowTime) return `Overdue since ${timeOfDay(dueTime)}`;
  const label = dayLabel(dueOn, today);
  return label === "Today" || label === "Tomorrow" ? `Due ${label.toLowerCase()}${at}` : `Due ${label}${at}`;
}

/** "Dec 2, 3:05 PM" (or "Today, 3:05 PM") in the app's time zone. Server only: uses Intl. */
export function momentLabel(isoTime: string, timeZone: string, today: string): string {
  const at = new Date(isoTime);
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
  return `${dayLabel(todayIn(timeZone, at), today)}, ${time.replace(/ /g, " ")}`;
}

/** "Today", "1 day", "12 days". */
export function daysInLabel(days: number): string {
  return days <= 0 ? "Today" : days === 1 ? "1 day" : `${days} days`;
}

/** "(718) 555-0142" for a 10-digit US number; anything else as stored. */
export function formatPhone(digits: string): string {
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : digits;
}

/** A name to show for a lead with none on file. */
export function displayName(r: { full_name: string | null; email: string | null; phone: string | null }): string {
  if (r.full_name) return unshout(r.full_name);
  if (r.email) return r.email;
  if (r.phone) return formatPhone(r.phone);
  return "No name yet";
}

/**
 * A name typed all in capitals ("JENNIFER OHLSSON", common in imports) shown as "Jennifer Ohlsson".
 * For showing only: what's stored stays as it was. Names with any lower case are left alone.
 */
export function unshout(name: string): string {
  if (!/\p{Lu}.*\p{Lu}/u.test(name) || /\p{Ll}/u.test(name)) return name;
  // Initials ("JD") stay as they are; longer words get a capital at each part ("Mary-Ann", "O'Neil").
  return name.replace(/\S+/gu, (word) =>
    word.replace(/\P{L}/gu, "").length <= 2 ? word : word.toLowerCase().replace(/(^|['’-])(\p{Ll})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase()),
  );
}

/** "100% plan, from Google, NY" — whatever is known, in one plain line. */
export function describeLead(card: Pick<LeadCard, "plan" | "source" | "state">): string {
  const parts = [
    card.plan ? PLAN_LABELS[card.plan] : null,
    card.source !== "unknown" ? `from ${sourceLabel(card.source).replace("Cold email", "cold email")}` : null,
    card.state,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Plan and source not known yet";
}

/**
 * Up to two letters for an avatar; "?" when the name has no words (a phone number, "-"). A credential
 * or suffix after the name ("Adam W. Krzesniak CBR", "John Smith Jr.") isn't the last name: a short
 * all-capitals word is skipped, unless the whole name is in capitals.
 */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\s'-]/gu, " ").trim().split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  const shouted = !/\p{Ll}/u.test(name);
  const extra = (w: string) => /^(jr|sr|ii|iii|iv)$/i.test(w) || (!shouted && /^\p{Lu}{2,4}$/u.test(w));
  let last = words.length - 1;
  while (last > 0 && extra(words[last])) last--;
  return ((words[0]?.[0] ?? "") + (last > 0 ? words[last][0] : "")).toUpperCase() || "?";
}
