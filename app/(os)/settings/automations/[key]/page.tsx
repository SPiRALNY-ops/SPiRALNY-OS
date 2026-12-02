import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AutomationWorkspace } from "@/components/automations/workspace";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { automationFolders, automationForBuilder, automationRuns } from "@/lib/automations/queries";
import { bookedMeetings } from "@/lib/automations/engine";
import { ensureLibrary } from "@/lib/automations/server";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { allTags } from "@/lib/leads/messaging";
import { momentIn } from "@/lib/leads/moment";
import { readSettings } from "@/lib/messaging/settings";

export const metadata: Metadata = { title: "Automation" };

/** One automation: build it, set it up, try it on a lead, and see who has been through it. */
export default function Page({ params }: PageProps<"/settings/automations/[key]">) {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <Link
        href="/settings#automations"
        className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Automations
      </Link>
      <Suspense fallback={<Skeleton aria-busy="true" aria-label="Loading the automation" className="h-96 w-full rounded-2xl" />}>
        <Content params={params} />
      </Suspense>
    </div>
  );
}

async function Content({ params }: { params: PageProps<"/settings/automations/[key]">["params"] }) {
  await connection();
  const user = await requireUser();
  const { key } = await params;
  if (!/^[a-z][a-z0-9_]{1,59}$/.test(key)) notFound();
  const db = await getDb();
  await ensureLibrary(db);
  const [data, runs, settings, tags, folders, meetingsBooked] = await Promise.all([
    automationForBuilder(db, key),
    automationRuns(db, key),
    readSettings(db),
    allTags(db),
    automationFolders(db),
    bookedMeetings(db),
  ]);
  if (!data) notFound();
  const tz = env().TIMEZONE;
  const now = new Date();
  const label = (iso: string | null) => (iso ? momentIn(new Date(iso), tz, now) : null);
  const manager = user.role === "owner" || user.role === "opslabs";
  const saved = label(data.summary.draftSavedAt);
  return (
    <AutomationWorkspace
      summary={data.summary}
      published={data.published}
      draft={data.draft}
      canPublish={manager}
      canSwitch={manager}
      tags={tags.map((t) => t.name)}
      folders={folders}
      timeZone={tz}
      companyAddress={settings.companyAddress}
      savedLabel={saved ? saved.charAt(0).toLowerCase() + saved.slice(1) : null}
      meetingsBooked={meetingsBooked}
      runs={runs.map((r) => ({
        ...r,
        startedLabel: label(r.startedAt)!,
        finishedLabel: label(r.finishedAt),
        nextLabel: label(r.nextAt),
        log: r.log.map((l) => ({ ...l, label: label(l.at)! })),
      }))}
    />
  );
}
