/**
 * Moments in the app's time zone, worded the same on the server and in the browser
 * ("Tomorrow, 9:00 AM"), and the next morning for "Send tomorrow at 9".
 */
import { todayIn } from "@/lib/analytics/range";
import { addWallDays, clockLabel, wallTime, zonedInstant } from "@/lib/time";
import { dayLabel } from "./format";

/** "Thu, Dec 3, 9:00 AM" (or "Today, 9:00 AM") in the time zone. */
export function momentIn(at: Date, timeZone: string, now: Date): string {
  return `${dayLabel(wallTime(timeZone, at).day, todayIn(timeZone, now))}, ${clockLabel(at, timeZone)}`;
}

/** The next 9 AM (or `hour`) in the time zone that's at least an hour away. */
export function nextMorning(now: Date, timeZone: string, hour = 9): Date {
  const w = wallTime(timeZone, now);
  const today = zonedInstant(w.day, hour, 0, timeZone);
  return today.getTime() - now.getTime() > 3_600_000 ? today : addWallDays(today, 1, timeZone);
}

/** A list's short time: "3:05 PM" today, "Yesterday", "Mon" this week, "Nov 28", "Nov 28, 2025". */
export function shortMoment(at: Date, timeZone: string, now: Date): string {
  const day = wallTime(timeZone, at).day;
  const today = todayIn(timeZone, now);
  if (day === today) return clockLabel(at, timeZone);
  const label = dayLabel(day, today);
  if (label === "Yesterday") return label;
  // "Thu, Dec 3" within the week -> "Thu"; otherwise as dayLabel words it.
  return /^[A-Z][a-z]{2}, /.test(label) ? label.slice(0, 3) : label;
}
