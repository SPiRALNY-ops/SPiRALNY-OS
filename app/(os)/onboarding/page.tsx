import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { OnboardingBoard } from "@/components/onboarding/onboarding-board";
import { PageHeader } from "@/components/shell/page-header";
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
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        className="mb-8"
        title="Onboarding"
        description="New agents' Welcome forms, and their accounts being set up once you say yes."
        info="When a new agent sends their Welcome form, it waits here for someone on the team to approve. Then Spiral OS makes their Google account, adds them to the groups and makes their SPiRALNY Cloud login, and emails them that it's ready."
      />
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
