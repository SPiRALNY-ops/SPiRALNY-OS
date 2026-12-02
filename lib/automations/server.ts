/**
 * Automations on this server: the runner's tick (the scheduler asks /api/cron/automations every
 * 30 seconds), and the library kept in step with the code.
 */
import "server-only";
import { getDb } from "@/lib/db";
import type { Db } from "@/lib/db/types";
import { env } from "@/lib/env";
import { appUrl, dispatchDeps, mailbox } from "@/lib/messaging/server";
import { processEvents, runDue, syncLibrary, type EngineDeps, type EventsResult, type RunDueResult } from "./engine";
import { LIBRARY } from "./library";

const holder = globalThis as unknown as { __spiralLibrarySynced?: Promise<unknown> };

/** Publishes the library's definitions once per server start (and creates new automations Off). */
export function ensureLibrary(db: Db): Promise<unknown> {
  holder.__spiralLibrarySynced ??= syncLibrary(db, LIBRARY).catch((error) => {
    holder.__spiralLibrarySynced = undefined;
    throw error;
  });
  return holder.__spiralLibrarySynced;
}

export function engineDeps(db: Db): EngineDeps {
  return {
    db,
    timeZone: env().TIMEZONE,
    appUrl: appUrl(),
    encryptionKey: dispatchDeps(db).encryptionKey,
    mailFrom: env().MAIL_SENDER,
    mailboxConnected: Boolean(mailbox()),
  };
}

export type AutomationsTick = { events: EventsResult; runs: RunDueResult };

export async function automationsTick(): Promise<AutomationsTick> {
  const db = await getDb();
  await ensureLibrary(db);
  const deps = engineDeps(db);
  const events = await processEvents(deps);
  const runs = await runDue(deps, { budgetMs: 20_000 });
  return { events, runs };
}
