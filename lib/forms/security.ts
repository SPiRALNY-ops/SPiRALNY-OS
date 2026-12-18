/**
 * What keeps Spiral OS's public forms safe:
 *  - Welcome links: made for one person and one form, signed (HMAC-SHA256 with a key derived from
 *    APP_ENCRYPTION_KEY just for this), good for 60 days, and used once (the entry keeps its nonce,
 *    unique). Nothing about the person is readable in the link.
 *  - A time trap: the page carries a signed time; a form sent within 3 seconds of loading (a bot)
 *    or more than a day later (a stale or copied page) is refused.
 *  - A honeypot field people never see (lib/forms/honeypot), checked by the route.
 *  - A rate limit per sender address: 5 tries in 10 minutes, 30 in a day. The address is kept
 *    only as a keyed hash.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "@/lib/db/types";

type Tx = Pick<Db, "query">;

const SIG = 16;
export const LINK_DAYS = 60;
export const MIN_FILL_MS = 3_000;
export const MAX_PAGE_AGE_MS = 24 * 3600_000;
export const HONEYPOT = "website";

const derive = (key: Buffer, purpose: string) => Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), `spiral-os ${purpose} v1`, 32));
const mac = (key: Buffer, purpose: string, ...parts: (Buffer | string)[]) => {
  const h = createHmac("sha256", derive(key, purpose));
  for (const p of parts) h.update(p);
  return h.digest().subarray(0, SIG);
};
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

const uuidBytes = (id: string) => Buffer.from(id.replace(/-/g, ""), "hex");
const uuidFrom = (b: Buffer) => {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** A Welcome link's token: person (16 bytes) + expiry (4) + nonce (8) + signature over those and the form. */
export function welcomeToken(personId: string, slug: string, key: Buffer, now = new Date(), days = LINK_DAYS): string {
  const id = uuidBytes(personId);
  if (id.length !== 16) throw new Error("Not a person id.");
  const exp = Buffer.alloc(4);
  exp.writeUInt32BE(Math.floor(now.getTime() / 1000) + days * 86400);
  const nonce = randomBytes(8);
  const body = Buffer.concat([id, exp, nonce]);
  return Buffer.concat([body, mac(key, "welcome link", body, slug)]).toString("base64url");
}

export type WelcomeLink = { personId: string; nonce: string; expiresAt: Date };

/** Who the link was made for, "expired", or null when Spiral OS didn't make it (for this form). */
export function readWelcomeToken(token: string, slug: string, key: Buffer, now = new Date()): WelcomeLink | "expired" | null {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== 28 + SIG) return null;
  const body = raw.subarray(0, 28);
  if (!same(raw.subarray(28), mac(key, "welcome link", body, slug))) return null;
  const expiresAt = new Date(body.readUInt32BE(16) * 1000);
  if (expiresAt.getTime() < now.getTime()) return "expired";
  return { personId: uuidFrom(body.subarray(0, 16)), nonce: body.subarray(20, 28).toString("hex"), expiresAt };
}

/** The signed time a page was shown at, for the time trap. */
export function pageStamp(key: Buffer, now = new Date()): string {
  const t = Buffer.alloc(6);
  t.writeUIntBE(now.getTime(), 0, 6);
  return Buffer.concat([t, mac(key, "form time", t)]).toString("base64url");
}

/** "ok", or why the time is wrong: "fast" (a bot), "stale" (an old or copied page), "bad" (made up). */
export function checkStamp(stamp: string, key: Buffer, now = new Date()): "ok" | "fast" | "stale" | "bad" {
  const raw = Buffer.from(stamp ?? "", "base64url");
  if (raw.length !== 6 + SIG || !same(raw.subarray(6), mac(key, "form time", raw.subarray(0, 6)))) return "bad";
  const age = now.getTime() - raw.readUIntBE(0, 6);
  if (age < MIN_FILL_MS) return "fast";
  if (age > MAX_PAGE_AGE_MS) return "stale";
  return "ok";
}

/**
 * The sender's address. Railway documents X-Real-IP as "for identifying client's remote IP" (its
 * Specs & Limits page, Request Headers), so that comes first. Without it, the right-most entry of
 * X-Forwarded-For: the one the nearest proxy added (anything to its left came from the sender).
 */
export function clientAddress(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const xff = headers.get("x-forwarded-for");
  const last = xff?.split(",").map((s) => s.trim()).filter(Boolean).at(-1);
  return last || "unknown";
}

export const LIMITS = [
  { ms: 10 * 60_000, max: 5 },
  { ms: 24 * 3600_000, max: 30 },
] as const;

/**
 * Counts this try; false when the sender has tried too often (the try is still counted). The try is
 * written first and counted after, itself included: tries sent at the same moment each see the
 * others that went before, so no more than the limit ever pass.
 */
export async function allowTry(db: Tx, address: string, key: Buffer, now = new Date()): Promise<boolean> {
  const k = hitKey(address, key);
  await db.query("insert into spiral.form_hits (key, at) values ($1, $2)", [k, now.toISOString()]);
  const counts = await hitCounts(db, k, now);
  if (Math.random() < 0.02) await db.query("delete from spiral.form_hits where at < $1", [new Date(now.getTime() - 2 * LIMITS[1].ms).toISOString()]);
  return counts.recent <= LIMITS[0].max && counts.day <= LIMITS[1].max;
}

/**
 * Already at the limit, before the body is read (nothing is written): a sender over it is turned
 * away without Spiral OS reading another 12 MB from them. `allowTry` still counts the tries that pass.
 */
export async function overLimit(db: Tx, address: string, key: Buffer, now = new Date()): Promise<boolean> {
  const counts = await hitCounts(db, hitKey(address, key), now);
  return counts.recent >= LIMITS[0].max || counts.day >= LIMITS[1].max;
}

const hitKey = (address: string, key: Buffer) => createHmac("sha256", derive(key, "form address")).update(address).digest("hex").slice(0, 32);

async function hitCounts(db: Tx, k: string, now: Date) {
  const [counts] = await db.query<{ recent: number; day: number }>(
    `select count(*) filter (where at > $2)::int as recent, count(*)::int as day from spiral.form_hits where key = $1 and at > $3`,
    [k, new Date(now.getTime() - LIMITS[0].ms).toISOString(), new Date(now.getTime() - LIMITS[1].ms).toISOString()],
  );
  return counts;
}
