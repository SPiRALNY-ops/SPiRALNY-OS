/**
 * Newsletters on this server: the tick the scheduler runs every minute (/api/cron/newsletters), and
 * a nudge right after one is scheduled to go now, so it doesn't wait for the next minute.
 */
import "server-only";
import { after } from "next/server";
import { getDb } from "@/lib/db";
import type { Db } from "@/lib/db/types";
import { env } from "@/lib/env";
import { appUrl, dispatchDeps, mailbox } from "@/lib/messaging/server";
import { processNewsletters, whyWaiting, type NewsletterDeps, type NewsletterTick } from "./engine";

export function newsletterDeps(db: Db): NewsletterDeps {
  const d = dispatchDeps(db);
  return { db, ceiling: d.ceiling, appUrl: appUrl(), encryptionKey: d.encryptionKey, mailFrom: env().MAIL_SENDER, mailboxConnected: Boolean(mailbox()) };
}

export async function newslettersTick(): Promise<NewsletterTick> {
  return processNewsletters(newsletterDeps(await getDb()));
}

/** Why newsletters can't go out right now (shown on the Newsletters pages), or null. */
export async function newslettersWaiting(db: Db): Promise<string | null> {
  return whyWaiting(newsletterDeps(db));
}

export function kickNewsletters() {
  after(async () => {
    try {
      await newslettersTick();
    } catch (error) {
      console.error("[newsletters] tick failed", error instanceof Error ? error.message : error);
    }
  });
}
