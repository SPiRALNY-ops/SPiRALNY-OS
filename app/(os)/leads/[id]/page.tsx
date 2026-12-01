import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { LeadRecordView, NotInLeads } from "@/components/leads/record/record-view";
import { RecordSkeleton } from "@/components/leads/record/record-skeleton";
import { canSee, requireUser } from "@/lib/auth/session";
import { leadIdFrom } from "@/lib/leads/params";

export const metadata: Metadata = { title: "Lead" };

/** One lead on its own page: a shared link, or a refresh while the lead was open over the board. */
export default function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <Link
        href="/leads"
        className="inline-flex items-center gap-1.5 self-start rounded-full text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        All leads
      </Link>
      <div className="rounded-2xl border bg-card p-5 shadow-xs sm:p-7">
        <Suspense fallback={<RecordSkeleton />}>
          <FullRecord params={params} />
        </Suspense>
      </div>
    </div>
  );
}

async function FullRecord({ params }: { params: Promise<{ id: string }> }) {
  await connection(); // always at request time
  const user = await requireUser();
  if (!canSee(user, "leads")) return <NotInLeads />;
  const id = leadIdFrom((await params).id);
  if (!id) return <NotInLeads />;
  return <LeadRecordView id={id} viewerId={user.id} variant="page" />;
}
