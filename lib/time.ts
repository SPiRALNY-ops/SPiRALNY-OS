/**
 * Wall-clock time in a time zone (New York unless told otherwise), safe across the daylight-saving
 * changes: "9 AM tomorrow in New York" is found by asking Intl what the offset is at that moment,
 * never by adding 24 hours.
 */

export type WallTime = { day: string; hour: number; minute: number };

const parts = (timeZone: string, at: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .formatToParts(at)
    .reduce<Record<string, string>>((acc, p) => ({ ...acc, [p.type]: p.value }), {});

/** The day ("YYYY-MM-DD"), hour and minute on the wall clock in `timeZone` at `at`. */
export function wallTime(timeZone: string, at: Date): WallTime {
  const p = parts(timeZone, at);
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

/** How far `timeZone` is ahead of UTC at `at`, in minutes (New York: -300 in winter, -240 in summer). */
function offsetMinutes(timeZone: string, at: Date): number {
  const p = parts(timeZone, at);
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/**
 * The instant the wall clock in `timeZone` shows `day` at `hour:minute`. In the autumn overlap
 * (1:30 AM happens twice) it is the first one; in the spring-forward gap (2:30 AM doesn't exist)
 * it is the same distance past the jump (3:30 AM), as calendars do.
 */
export function zonedInstant(day: string, hour: number, minute: number, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hour, minute);
  // The offsets in force a day either side: clock changes are months apart, so these are the
  // only two the answer can use.
  const before = offsetMinutes(timeZone, new Date(asUtc - 86_400_000));
  const after = offsetMinutes(timeZone, new Date(asUtc + 86_400_000));
  const matches = [...new Set([before, after])]
    .map((offset) => asUtc - offset * 60_000)
    .filter((at) => {
      const w = wallTime(timeZone, new Date(at));
      return w.day === day && w.hour === hour && w.minute === minute;
    });
  if (matches.length) return new Date(Math.min(...matches));
  return new Date(asUtc - before * 60_000);
}

/** `day` plus `n` calendar days. */
export function addDaysTo(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The same wall-clock time `n` days later (so a daily follow-up stays at 10 AM across a clock change). */
export function addWallDays(at: Date, n: number, timeZone: string): Date {
  const w = wallTime(timeZone, at);
  return zonedInstant(addDaysTo(w.day, n), w.hour, w.minute, timeZone);
}

/** "3:05 PM" in the time zone. */
export function clockLabel(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at).replace(/ /g, " ");
}
