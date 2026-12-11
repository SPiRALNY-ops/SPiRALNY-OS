/**
 * The send gate: the one place that decides whether a message may leave Spiral OS now. Pure (no
 * database, no clock of its own), so every rule is tested on its own. The checks, in order:
 *  1. there is somewhere to send it;
 *  2. it isn't too late (an automated reminder past its time is dropped, never sent late);
 *  3. they haven't opted out of this channel;
 *  4. they're still on the board (removed people get nothing);
 *  5. texts wait for quiet hours to end where they are (their number's time zone, else Spiral NY's),
 *     or are skipped, or go now if a person chose that;
 *  6. email stays under the daily cap for the info@ mailbox;
 *  7. last, the channel's mode: switched off ("outbox") or test-only ("allowlist") holds it.
 * Mode comes last on purpose: in outbox mode a message is still deferred, skipped or canceled
 * exactly as it would be live, so trying things out shows what would really happen.
 */
import { addDaysTo, wallTime, zonedInstant } from "@/lib/time";
import { SUPPRESSION_LABELS, type Channel, type Purpose, type QuietPolicy, type SendMode, type SuppressionReason } from "./types";
import { theirZones } from "./phone-zones";

export type GateInput = {
  channel: Channel;
  purpose: Purpose;
  /** Normalized: a lower-case email or an E.164 phone. */
  to: string | null;
  mode: SendMode;
  allowlisted: boolean;
  suppressed: SuppressionReason | null;
  /** The person was removed from Leads (alerts and tests have no person). */
  personRemoved: boolean;
  quietPolicy: QuietPolicy;
  quietHours: { start: number; end: number };
  /** Spiral NY's time zone: quiet hours use it when the number doesn't say where they are. */
  timeZone: string;
  now: Date;
  maxLateAt: Date | null;
  /** Emails sent from the mailbox in the last 24 hours, and the cap. */
  sentLast24h: number;
  dailyCap: number;
};

export type CancelCode = "no_address" | "too_late" | "opted_out" | "removed" | "quiet_hours";

export type GateDecision =
  | { action: "send" }
  | { action: "hold"; reason: string }
  | { action: "cancel"; code: CancelCode; reason: string }
  | { action: "defer"; until: Date; reason: string };

/** Minutes an email waits when the mailbox has reached its daily cap. */
export const CAP_RETRY_MINUTES = 10;

/**
 * When quiet hours end next (the start of the sending window), or null when it's open now. With
 * several zones (a number whose area code spans two), the window is open only when it's open in
 * each, so it opens at one of their starts. Zones too far apart to share a window use the first.
 */
export function quietUntil(now: Date, quiet: { start: number; end: number }, timeZones: string | readonly string[]): Date | null {
  const zones = typeof timeZones === "string" ? [timeZones] : timeZones;
  if (!zones.length) return null;
  const openIn = (z: string, t: Date) => {
    const h = wallTime(z, t).hour;
    return h >= quiet.start && h < quiet.end;
  };
  const openAt = (t: Date, among: readonly string[]) => among.every((z) => openIn(z, t));
  if (openAt(now, zones)) return null;
  const next = (among: readonly string[]) =>
    among
      .flatMap((z) => [0, 1, 2].map((d) => zonedInstant(addDaysTo(wallTime(z, now).day, d), quiet.start, 0, z)))
      .filter((t) => t > now)
      .sort((a, b) => a.getTime() - b.getTime())
      .find((t) => openAt(t, among));
  return next(zones) ?? next(zones.slice(0, 1)) ?? null;
}

export function decide(m: GateInput): GateDecision {
  if (!m.to) return { action: "cancel", code: "no_address", reason: m.channel === "email" ? "They have no email address." : "They have no number that can get texts." };
  if (m.maxLateAt && m.now > m.maxLateAt) return { action: "cancel", code: "too_late", reason: "Its time had passed, so it wasn't sent late." };
  if (m.suppressed) {
    const what = m.channel === "email" ? "emails" : "texts";
    return { action: "cancel", code: "opted_out", reason: `They opted out of ${what} (${SUPPRESSION_LABELS[m.suppressed]}).` };
  }
  if (m.personRemoved) return { action: "cancel", code: "removed", reason: "They were removed from Leads." };

  if (m.channel === "sms" && m.quietPolicy !== "ignore" && m.purpose !== "alert") {
    const until = quietUntil(m.now, m.quietHours, theirZones(m.to, m.timeZone));
    if (until) {
      if (m.quietPolicy === "skip") return { action: "cancel", code: "quiet_hours", reason: "It was quiet hours for them, so it was skipped." };
      if (m.maxLateAt && until > m.maxLateAt) return { action: "cancel", code: "too_late", reason: "Quiet hours would have made it late, so it wasn't sent." };
      return { action: "defer", until, reason: "Waiting for quiet hours to end." };
    }
  }

  if (m.channel === "email" && m.sentLast24h >= m.dailyCap) {
    const until = new Date(m.now.getTime() + CAP_RETRY_MINUTES * 60_000);
    if (m.maxLateAt && until > m.maxLateAt) return { action: "cancel", code: "too_late", reason: "The daily email limit would have made it late, so it wasn't sent." };
    return { action: "defer", until, reason: `The mailbox reached its ${m.dailyCap.toLocaleString("en-US")} emails a day; it goes out as room frees up.` };
  }

  if (m.mode === "outbox") return { action: "hold", reason: `Sending ${m.channel === "email" ? "email" : "texts"} is switched off, so nothing was sent.` };
  if (m.mode === "allowlist" && !m.allowlisted) return { action: "hold", reason: "Test mode: only the team's own addresses get messages, so nothing was sent." };
  return { action: "send" };
}
