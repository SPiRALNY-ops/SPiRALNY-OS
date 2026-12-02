/**
 * Unsubscribe links. Each automated or marketing email carries a link made from the message's id
 * and a signature (HMAC-SHA256 with a key derived from APP_ENCRYPTION_KEY just for this), so a link
 * can't be guessed or made up for someone else's address, and the address itself never appears in
 * the link. The same token works for the page (GET shows "Unsubscribe?") and for the one-click
 * POST mail apps send (RFC 8058).
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

const SIG_BYTES = 16;

function unsubscribeKey(encryptionKey: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", encryptionKey, Buffer.alloc(0), "spiral-os unsubscribe v1", 32));
}

const uuidBytes = (id: string) => Buffer.from(id.replace(/-/g, ""), "hex");
const uuidFrom = (b: Buffer) => {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

export function unsubscribeToken(messageId: string, encryptionKey: Buffer): string {
  const id = uuidBytes(messageId);
  if (id.length !== 16) throw new Error("Not a message id.");
  const sig = createHmac("sha256", unsubscribeKey(encryptionKey)).update(id).digest().subarray(0, SIG_BYTES);
  return Buffer.concat([id, sig]).toString("base64url");
}

/** The message id the token was made for, or null when it isn't a token Spiral OS made. */
export function verifyUnsubscribeToken(token: string, encryptionKey: Buffer): string | null {
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== 16 + SIG_BYTES) return null;
  const id = raw.subarray(0, 16);
  const expected = createHmac("sha256", unsubscribeKey(encryptionKey)).update(id).digest().subarray(0, SIG_BYTES);
  return timingSafeEqual(expected, raw.subarray(16)) ? uuidFrom(id) : null;
}

/** The two addresses mail apps use: the page (shown in the email) and the one-click POST endpoint. */
export function unsubscribeUrls(appUrl: string, token: string): { page: string; oneClick: string } {
  const base = appUrl.replace(/\/+$/, "");
  return { page: `${base}/u/${token}`, oneClick: `${base}/api/unsubscribe/${token}` };
}
