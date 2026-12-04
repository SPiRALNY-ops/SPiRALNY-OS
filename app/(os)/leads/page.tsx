import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { Lock } from "lucide-react";
import { Board } from "@/components/leads/board";
import { LeadList } from "@/components/leads/lead-list";
import { LeadsFrame } from "@/components/leads/leads-frame";
import { Skeleton } from "@/components/ui/skeleton";
import { canSee, requireUser } from "@/lib/auth/session";
import { parseLeadsParams } from "@/lib/leads/params";
import { boardData, boardTags, headline, listData, stageCounts, teamMembers } from "@/lib/leads/queries";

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
      <div className="p-4 sm:p-6 lg:p-8">
        <div className="flex items-start gap-3 rounded-xl border bg-card p-5">
          <Lock aria-hidden className="mt-0.5 size-5 text-muted-foreground" />
          <p className="font-semibold">Leads isn&apos;t open to this login. Ask Marcel or OpsLabs.</p>
        </div>
      </div>
    );
  }
  const view = parseLeadsParams(await searchParams);
  const teamP = teamMembers();
  const [head, team, tags, body] = await Promise.all([
    headline(),
    teamP,
    boardTags(),
    view.view === "list"
      ? Promise.all([listData(view.filters, user.id, view.sort, view.limit), stageCounts(view.filters, user.id), teamP]).then(([data, counts, team]) => (
          <LeadList data={data} view={view} stageCounts={counts} team={team} />
        ))
      : boardData(view.filters, user.id, view.limit).then((data) => <Board data={data} view={view} />),
  ]);

  return (
    <LeadsFrame view={view} head={head} team={team} tags={tags} viewerId={user.id}>
      {body}
    </LeadsFrame>
  );
}

function LeadsSkeleton() {
  return (
    <div className="flex min-h-[calc(100svh-3.5rem)] flex-col lg:min-h-svh xl:h-svh" aria-label="Loading leads" aria-busy>
      <div className="border-b px-4 pt-4 pb-3 sm:px-6 lg:px-8 lg:pt-6">
        <div className="flex items-end justify-between gap-4">
          <Skeleton className="h-9 w-28" />
          <Skeleton className="hidden h-9 w-96 rounded-full sm:block" />
        </div>
        <Skeleton className="mt-3 h-8 w-64 rounded-full" />
      </div>
      <div className="grid flex-1 gap-3 px-4 py-4 sm:px-6 lg:px-8 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-72 rounded-2xl xl:h-full max-xl:[&:nth-child(n+2)]:hidden" />
        ))}
      </div>
    </div>
  );
}
