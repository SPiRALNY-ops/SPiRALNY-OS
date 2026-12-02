import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AutomationDetail } from "@/components/settings/automation-detail";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { previewSteps } from "@/lib/automations/preview";
import { automationRuns, listAutomations } from "@/lib/automations/queries";
import { ensureLibrary } from "@/lib/automations/server";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { momentIn } from "@/lib/leads/moment";
import { readSettings } from "@/lib/messaging/settings";

export const metadata: Metadata = { title: "Automation" };

/** One automation: what starts it, its steps in words, what stops it, and who has been through it. */
export default function Page({ params }: PageProps<"/settings/automations/[key]">) {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <Link
        href="/settings#automations"
        className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Settings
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
  const [all, runs, settings] = await Promise.all([listAutomations(db), automationRuns(db, key), readSettings(db)]);
  const automation = all.find((a) => a.key === key);
  if (!automation) notFound();
  const tz = env().TIMEZONE;
  const now = new Date();
  const label = (iso: string | null) => (iso ? momentIn(new Date(iso), tz, now) : null);
  return (
    <AutomationDetail
      automation={automation}
      canEdit={user.role === "owner" || user.role === "opslabs"}
      previews={previewSteps(automation.definition.steps, settings.companyAddress)}
      mailFrom={env().MAIL_SENDER}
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
