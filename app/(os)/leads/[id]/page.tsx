import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { LeadRecordView, NotInLeads } from "@/components/leads/record/record-view";
import { RecordSkeleton } from "@/components/leads/record/record-skeleton";
import { canSee, getSession, isManager, requireUser } from "@/lib/auth/session";
import { query } from "@/lib/db";
import { displayName } from "@/lib/leads/format";
import { leadIdFrom } from "@/lib/leads/params";

/**
 * The browser tab says whose page it is ("Daniel Lozinsky · Spiral OS"), so several open leads can be
 * told apart. Only someone who may open Leads gets the name; anyone else, or a lead not on the board,
 * gets "Lead". It streams in beside the page (the page is dynamic: FullRecord awaits connection()).
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await connection();
  const session = await getSession();
  const id = leadIdFrom((await params).id);
  if (session.status !== "signed-in" || !canSee(session.user, "leads") || !id) return { title: "Lead" };
  const [p] = await query<{ full_name: string | null; email: string | null; phone: string | null }>(
    "select full_name, email, phone from spiral.people where id = $1 and removed_at is null and origin <> 'lead_sheet'",
    [id],
  );
  return { title: p ? displayName(p) : "Lead" };
}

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
