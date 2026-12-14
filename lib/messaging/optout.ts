/**
 * Unsubscribing from a link in an email: the token names the message, the message names the
 * address. The page shows the address half-hidden ("j•••@gmail.com"), so a forwarded email doesn't
 * reveal it in full, and nothing is changed until the person presses the button (or their mail
 * app sends the one-click POST).
 */
import type { Db } from "@/lib/db/types";
import { suppress } from "./outbox";
import { verifyUnsubscribeToken } from "./unsubscribe";

export function maskEmail(address: string): string {
  const [local, domain] = address.split("@");
  if (!domain) return "your address";
  return `${local.slice(0, 1)}•••@${domain}`;
}

export type TokenInfo = { status: "invalid" } | { status: "ok" | "already"; masked: string };

async function messageFor(db: Pick<Db, "query">, token: string, key: Buffer) {
  const id = verifyUnsubscribeToken(token, key);
  if (!id) return null;
  const [m] = await db.query<{ id: string; to_address: string; person_id: string | null }>(
    "select id, to_address, person_id from spiral.messages where id = $1 and channel = 'email' and direction = 'out'",
    [id],
  );
  return m ?? null;
}

export async function describeUnsubscribe(db: Pick<Db, "query">, token: string, key: Buffer): Promise<TokenInfo> {
  const m = await messageFor(db, token, key);
  if (!m) return { status: "invalid" };
  const [s] = await db.query("select 1 from spiral.suppressions where channel = 'email' and address = $1", [m.to_address]);
  return { status: s ? "already" : "ok", masked: maskEmail(m.to_address) };
}

export async function unsubscribe(db: Db, token: string, key: Buffer): Promise<TokenInfo> {
  return db.transaction(async (tx) => {
    const m = await messageFor(tx, token, key);
    if (!m) return { status: "invalid" } as const;
    const added = await suppress(tx, { channel: "email", address: m.to_address, reason: "unsubscribed", detail: "Unsubscribe link", personId: m.person_id, messageId: m.id });
    return { status: added ? "ok" : "already", masked: maskEmail(m.to_address) } as const;
  });
}
