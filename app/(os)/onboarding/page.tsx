import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { OnboardingBoard } from "@/components/onboarding/onboarding-board";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { momentIn } from "@/lib/leads/moment";
import { connections } from "@/lib/onboarding/server";
import { listOnboardings } from "@/lib/onboarding/store";

export const metadata: Metadata = { title: "Onboarding" };

/** New agents: their sent Welcome forms waiting for the team's yes, then their accounts being set up. */
export default function OnboardingPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <header className="mb-8">
        <h1 className="brand-underline text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">Onboarding</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">New agents&apos; Welcome forms, and their accounts being set up once you say yes.</p>
      </header>
      <Suspense fallback={<Skeleton aria-busy="true" aria-label="Loading onboarding" className="h-80 w-full rounded-2xl" />}>
        <Content />
      </Suspense>
    </div>
  );
}

async function Content() {
  await connection();
  const user = await requireUser();
  const db = await getDb();
  const items = await listOnboardings(db);
  const now = new Date();
  const tz = env().TIMEZONE;
  return (
    <OnboardingBoard
      items={items.map((o) => ({ ...o, sentLabel: momentIn(new Date(o.createdAt), tz, now), finishedLabel: o.finishedAt ? momentIn(new Date(o.finishedAt), tz, now) : null }))}
      connections={connections()}
      manager={user.role === "owner" || user.role === "opslabs"}
    />
  );
}
