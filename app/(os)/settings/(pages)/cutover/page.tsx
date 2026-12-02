import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { CutoverChecklist } from "@/components/settings/cutover-checklist";
import { Section } from "@/components/settings/section";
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
    <Section
      id="cutover"
      title="Switching over"
      intro="Everything that must be true before Spiral NY cancels HighLevel, in order."
      info="Spiral OS ticks what it can see for itself (connections, sending, automations, the contact form, HighLevel's change check). The steps outside it are ticked by whoever does them, and the checklist keeps who and when."
    >
      <Suspense fallback={<Skeleton aria-busy="true" aria-label="Loading the checklist" className="h-96 w-full rounded-2xl" />}>
        <Content />
      </Suspense>
    </Section>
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
