import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { CutoverChecklist } from "@/components/settings/cutover-checklist";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { calendarConfigured } from "@/lib/calendar/server";
import { voiceConfig } from "@/lib/calls/server";
import { cutoverStages, readCutover, sideBySide, type Signals } from "@/lib/cutover/status";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { appUrl, mailbox, twilioConfig } from "@/lib/messaging/server";
import { ceilingFrom, effectiveModes, readSettings } from "@/lib/messaging/settings";
import { connections } from "@/lib/onboarding/server";
import { storageFromEnv } from "@/lib/storage";

export const metadata: Metadata = { title: "Switching over" };

/** The cutover checklist: what must be true before Spiral NY cancels HighLevel, and how far along it is. */
export default function Page() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <Link
        href="/settings"
        className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Settings
      </Link>
      <header className="mb-8">
        <h1 className="brand-underline text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">Switching over</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Everything that must be true before Spiral NY cancels HighLevel, in order. Spiral OS ticks what it can see for itself; the rest is ticked by whoever does it.
        </p>
      </header>
      <Suspense fallback={<Skeleton aria-busy="true" aria-label="Loading the checklist" className="h-96 w-full rounded-2xl" />}>
        <Content />
      </Suspense>
    </div>
  );
}

async function Content() {
  await connection();
  const user = await requireUser();
  const db = await getDb();
  const e = env();
  const [settings, state, sbs] = await Promise.all([readSettings(db), readCutover(db), sideBySide(db)]);
  const modes = effectiveModes(ceilingFrom(e), settings);
  const c = connections();
  const signals: Signals = {
    appUrl: appUrl(),
    mailbox: Boolean(mailbox()),
    texts: Boolean(twilioConfig()),
    calls: Boolean(voiceConfig()),
    calendar: calendarConfigured(),
    googleAccounts: c.google,
    wordpress: c.wordpress,
    storage: storageFromEnv()?.kind ?? null,
    zapier: Boolean(e.ZAPIER_SECRET && e.ZAPIER_SECRET.length >= 24),
    modes,
    production: e.NODE_ENV === "production",
  };
  const stages = await cutoverStages(db, signals, state);
  return <CutoverChecklist stages={stages} sideBySide={sbs} canTick={user.role === "owner" || user.role === "opslabs"} lastMarketing={state.lastHighLevelMarketing} />;
}
