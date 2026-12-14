import { callSelf } from "./self";

/** How often the server asks itself whether the morning sync is due (it runs once a day, after 6 AM New York). */
const CHECK_EVERY_MS = 10 * 60 * 1000;
/** How often it looks for new form entries, so a new lead reaches Leads within about a minute. */
const FORMS_EVERY_MS = 60 * 1000;
/** How often it sends what's due and reads new email (Leads' conversations). */
const MESSAGES_EVERY_MS = 20 * 1000;
/** How often it carries the HighLevel import forward (and, every 10 minutes, checks for changes). */
const HIGHLEVEL_EVERY_MS = 60 * 1000;
/** How often automations read new events and take their due steps. */
const AUTOMATIONS_EVERY_MS = 30 * 1000;
/** How often approved agents are set up and Marcel's calendar is read. */
const ONBOARDING_EVERY_MS = 60 * 1000;

/**
 * The daily schedule, run inside the web server (started from instrumentation.ts):
 *  - once the server answers, build every Analytics range into the cache;
 *  - then every 10 minutes ask /api/cron/sync?when=due, which starts the day's
 *    sync once it's past 6 AM in New York and today's hasn't run;
 *  - every minute ask /api/cron/sync?only=forms, which stores new form entries (new leads);
 *  - every 20 seconds ask /api/cron/messages, which sends what's due and reads new email;
 *  - every minute ask /api/cron/highlevel, which carries the HighLevel import forward and
 *    checks HighLevel for changes every 10 minutes (read-only) until Spiral NY cancels it;
 *  - and every 30 seconds ask /api/cron/automations, which starts and stops automation runs and
 *    takes their due steps (what they send goes through the outbox above);
 *  - every minute ask /api/cron/onboarding (approved agents' accounts), /api/cron/calendar
 *    (Marcel's calendar: new, moved and canceled meetings) and /api/cron/calls (recordings to keep,
 *    calls Twilio never finished telling us about) and /api/cron/newsletters (the next few people
 *    a newsletter goes to, handed to the outbox above).
 * Asking repeatedly (instead of firing at one fixed minute) means a restart or
 * deploy at the wrong moment never skips a day.
 */
export function startScheduler(): void {
  const holder = globalThis as unknown as { __spiralScheduler?: boolean };
  if (holder.__spiralScheduler || !process.env.CRON_SECRET) return;
  holder.__spiralScheduler = true;

  const log = (msg: string) => console.log(`[scheduler] ${msg}`);
  const checkDue = async () => {
    try {
      const res = await callSelf("/api/cron/sync?when=due", 30_000);
      const body = res ? ((await res.json()) as { status?: string }) : null;
      if (body?.status && body.status !== "not-due") log(`daily sync: ${body.status}`);
    } catch (error) {
      log(`due check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  let formsBusy = false;
  const checkForms = async () => {
    if (formsBusy) return; // the last check is still running
    formsBusy = true;
    try {
      const res = await callSelf("/api/cron/sync?only=forms", 50_000);
      const body = res ? ((await res.json()) as { status?: string; rows?: number }) : null;
      if (body?.status === "stored") log(`new form entries: ${body.rows}`);
    } catch {
      // A slow or failed check is retried in a minute; the route logs real failures itself.
    } finally {
      formsBusy = false;
    }
  };

  let messagesBusy = false;
  let lastMessagesError = 0;
  const checkMessages = async () => {
    if (messagesBusy) return;
    messagesBusy = true;
    try {
      const res = await callSelf("/api/cron/messages", 60_000);
      if (res && !res.ok && Date.now() - lastMessagesError > 15 * 60_000) {
        lastMessagesError = Date.now();
        log(`messages tick: HTTP ${res.status}`);
      }
    } catch {
      // Tried again in 20 seconds; the route logs real failures itself.
    } finally {
      messagesBusy = false;
    }
  };

  let highLevelBusy = false;
  const checkHighLevel = async () => {
    if (highLevelBusy) return;
    highLevelBusy = true;
    try {
      await callSelf("/api/cron/highlevel", 90_000);
    } catch {
      // Tried again in a minute; the route logs real failures itself.
    } finally {
      highLevelBusy = false;
    }
  };

  let automationsBusy = false;
  const checkAutomations = async () => {
    if (automationsBusy) return;
    automationsBusy = true;
    try {
      await callSelf("/api/cron/automations", 60_000);
    } catch {
      // Tried again in 30 seconds; the route logs real failures itself.
    } finally {
      automationsBusy = false;
    }
  };

  let onboardingBusy = false;
  const checkOnboarding = async () => {
    if (onboardingBusy) return;
    onboardingBusy = true;
    // Each on its own: one failing never skips the others. Tried again in a minute; the routes log
    // real failures themselves.
    for (const path of ["/api/cron/onboarding", "/api/cron/calendar", "/api/cron/calls", "/api/cron/newsletters"] as const)
      await callSelf(path, 120_000).catch(() => undefined);
    onboardingBusy = false;
  };

  // Analytics' cache is warmed first after a start, then its syncs begin; sending, reading mail,
  // automations, HighLevel, onboarding, the calendar and calls never wait for that warm-up.
  const warm = async (attempt = 1): Promise<void> => {
    try {
      const res = await callSelf("/api/cron/warm");
      if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
      log(`cache warmed: ${JSON.stringify(await res.json())}`);
    } catch (error) {
      // The server may not be listening yet right after start; try again shortly.
      if (attempt < 10) return void setTimeout(() => void warm(attempt + 1), 3000);
      log(`warm-up gave up: ${error instanceof Error ? error.message : String(error)}`);
    }
    await checkDue();
    setInterval(() => void checkDue(), CHECK_EVERY_MS).unref();
  };
  const boot = () => {
    void warm();
    setInterval(() => void checkForms(), FORMS_EVERY_MS).unref();
    setInterval(() => void checkMessages(), MESSAGES_EVERY_MS).unref();
    setInterval(() => void checkHighLevel(), HIGHLEVEL_EVERY_MS).unref();
    setInterval(() => void checkAutomations(), AUTOMATIONS_EVERY_MS).unref();
    setInterval(() => void checkOnboarding(), ONBOARDING_EVERY_MS).unref();
  };
  setTimeout(boot, 1500).unref();
}
