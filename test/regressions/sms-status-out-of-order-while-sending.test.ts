/**
 * A text whose server stopped between Twilio's answer and record(): it stays "sending", and Twilio's
 * delivery reports land in the "sending" branch of applySmsStatus, which overwrites provider_status
 * with whichever report arrived last (reports can arrive out of order). "undelivered" then a late
 * "sent" leaves provider_status = 'sent'; reconcile then asks Twilio (which says "undelivered"), but
 * record() keeps `coalesce(provider_status, $5)`, so the text is marked sent and the lead Contacted.
 * Now: Twilio's furthest word is kept (a final one is never undone), and record() takes the furthest of it and its own.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { applySmsStatus, queueMessage, reconcile, type DispatchDeps } from "@/lib/messaging/outbox";
import type { SmsProvider } from "@/lib/messaging/providers";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";

const ME = "11111111-1111-4111-8111-111111111111";
const LIVE = { email: "live", sms: "live" } as const;
const AFTERNOON = new Date("2026-12-02T20:00:00Z");
let db: Db;

beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: LIVE });
});
afterEach(async () => {
  await db.close();
});

it("out-of-order Twilio reports on a text left 'sending' never turn a failed text into a sent one", async () => {
  const [{ id: p }] = await db.query<{ id: string }>(
    "insert into spiral.people (full_name, email, phone, origin) values ('Jane Doe', 'jane@x.com', '9175550134', 'website') returning id",
  );
  const id = await queueMessage(db, {
    personId: p,
    channel: "sms",
    purpose: "conversation",
    to: "+19175550134",
    bodyText: "Hi Jane, it's Marcel",
    senderId: ME,
    sendAfter: new Date(AFTERNOON.getTime() - 1000),
  });
  // Claimed and handed to Twilio; the server stopped before record() wrote anything.
  await db.query("update spiral.messages set status = 'sending', claimed_at = $1::timestamptz - interval '5 minutes', attempts = 1 where id = $2", [
    AFTERNOON.toISOString(),
    id,
  ]);
  // Twilio's reports, out of order: the carrier refused it, then the earlier "sent" arrives late.
  await applySmsStatus(db, { messageId: id, sid: "SM1", status: "undelivered", errorCode: "30006", errorLabel: "That number can't get texts." });
  await applySmsStatus(db, { messageId: id, sid: "SM1", status: "sent", errorCode: null, errorLabel: null });

  // The reconciler finds it in Twilio's list, whose status is the real one: undelivered.
  const sms: SmsProvider = {
    async send() {
      throw new Error("never sent again");
    },
    async findSent() {
      return { providerId: "SM1", providerStatus: "undelivered" };
    },
  };
  const deps: DispatchDeps = {
    db,
    providers: { email: null, sms },
    ceiling: LIVE,
    timeZone: "America/New_York",
    now: () => AFTERNOON,
    appUrl: "https://os.spiralny.com",
    encryptionKey: Buffer.alloc(32, 1),
  } as DispatchDeps;
  await reconcile(deps);

  const [m] = await db.query<{ status: string; provider_status: string }>("select status, provider_status from spiral.messages where id = $1", [id]);
  expect(m.status).toBe("failed");
  const [lead] = await db.query<{ stage: string; first_contacted_at: Date | null }>("select stage, first_contacted_at from spiral.people where id = $1", [p]);
  expect(lead).toMatchObject({ stage: "new", first_contacted_at: null });
});
