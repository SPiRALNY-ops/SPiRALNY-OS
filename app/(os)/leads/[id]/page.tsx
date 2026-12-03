import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { LeadRecordView, NotInLeads } from "@/components/leads/record/record-view";
import { RecordSkeleton } from "@/components/leads/record/record-skeleton";
import { canSee, isManager, requireUser } from "@/lib/auth/session";
import { leadIdFrom } from "@/lib/leads/params";

export const metadata: Metadata = { title: "Lead" };

/** One lead on its own page: who they are, the conversation, and what to do next. */
export default function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<RecordSkeleton />}>
      <FullRecord params={params} />
    </Suspense>
  );
}

async function FullRecord({ params }: { params: Promise<{ id: string }> }) {
  await connection(); // always at request time
  const user = await requireUser();
  if (!canSee(user, "leads")) return <NotInLeads />;
  const id = leadIdFrom((await params).id);
  if (!id) return <NotInLeads />;
  return <LeadRecordView id={id} viewerId={user.id} manager={isManager(user)} />;
}
