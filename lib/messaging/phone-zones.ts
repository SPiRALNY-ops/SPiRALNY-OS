/**
 * Where a text lands, as far as its number can say: the time zone(s) of a North American number,
 * from libphonenumber's prefix table (lib/messaging/phone-zones-data.ts). Quiet hours use it, so a
 * lead with a California number isn't texted at 6 AM their time because it's 9 AM in New York.
 *
 * An area code that spans two zones (208 in Idaho, 605 in South Dakota) lists both, and quiet hours
 * then wait until the window is open in each. A number the table doesn't know (or one outside +1)
 * falls back to Spiral NY's own time zone, as before.
 */
import { LONGEST_PREFIX, PREFIXES, ZONES } from "./phone-zones-data";

let table: Map<string, string[]> | null = null;

function lookup(): Map<string, string[]> {
  if (!table) {
    table = new Map(
      PREFIXES.split(";").map((entry) => {
        const [prefix, zones] = entry.split(":");
        return [prefix, zones.split(",").map((i) => ZONES[Number(i)])];
      }),
    );
  }
  return table;
}

/** The zones a +1 number may be in (the longest known prefix wins), or [] when the table can't say. */
export function zonesForNumber(e164: string | null | undefined): string[] {
  const digits = e164?.trim().replace(/^\+/, "") ?? "";
  if (!/^1\d{10}$/.test(digits)) return [];
  const t = lookup();
  for (let n = LONGEST_PREFIX; n >= 4; n--) {
    const zones = t.get(digits.slice(0, n));
    if (zones) return zones;
  }
  return [];
}

/** The zones quiet hours follow for this number: its own, else `fallback` (Spiral NY's). */
export function theirZones(e164: string | null | undefined, fallback: string): string[] {
  const zones = zonesForNumber(e164);
  return zones.length ? zones : [fallback];
}
