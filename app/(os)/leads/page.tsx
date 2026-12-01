import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { Lock } from "lucide-react";
import { Board } from "@/components/leads/board";
import { LeadList } from "@/components/leads/lead-list";
import { LeadsBand } from "@/components/leads/leads-band";
import { LeadsFrame } from "@/components/leads/leads-frame";
import { Skeleton } from "@/components/ui/skeleton";
import { canSee, requireUser } from "@/lib/auth/session";
import { parseLeadsParams } from "@/lib/leads/params";
import { boardData, headline, listData, stageCounts, teamMembers } from "@/lib/leads/queries";

export const metadata: Metadata = { title: "Leads" };

/** The board (or the list) of every lead, read fresh on each visit: several people edit it at once. */
export default function LeadsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={<LeadsSkeleton />}>
      <LeadsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function LeadsContent({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Always at request time (never prerendered at build, whatever the build knows about sign-in).
  await connection();
  const user = await requireUser();
  if (!canSee(user, "leads")) {
    return (
      <div className="flex items-start gap-3 rounded-xl border bg-card p-5">
        <Lock aria-hidden className="mt-0.5 size-5 text-muted-foreground" />
        <p className="font-semibold">Leads isn&apos;t open to this login. Ask Marcel or OpsLabs.</p>
      </div>
    );
  }
  const view = parseLeadsParams(await searchParams);
  const [head, team, body] = await Promise.all([
    headline(),
    teamMembers(),
    view.view === "list"
      ? Promise.all([listData(view.filters, user.id, view.sort, view.limit), stageCounts(view.filters, user.id)]).then(([data, counts]) => (
          <LeadList data={data} view={view} stageCounts={counts} />
        ))
      : boardData(view.filters, user.id, view.limit).then((data) => <Board data={data} view={view} />),
  ]);

  return (
    <LeadsFrame view={view} team={team} viewerId={user.id}>
      <LeadsBand head={head} />
      {body}
      <p className="text-xs text-muted-foreground">
        Leads holds everyone who filled a form on spiralny.com (they appear within about a minute) and everyone added by hand. HighLevel&apos;s
        contacts join once HighLevel is connected. The old lead sheet isn&apos;t used here.
      </p>
    </LeadsFrame>
  );
}

function LeadsSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-label="Loading leads" aria-busy>
      <Skeleton className="h-11 w-full rounded-full" />
      <div className="h-56 rounded-2xl bg-[#252526] sm:h-48" />
      <Skeleton className="h-20 w-full rounded-xl" />
      <div className="grid gap-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-72 rounded-xl max-xl:last:hidden max-xl:[&:nth-child(n+2)]:hidden" />
        ))}
      </div>
    </div>
  );
}
