import { Suspense } from "react";
import { connection } from "next/server";
import { LeadRecordView, NotInLeads } from "@/components/leads/record/record-view";
import { RecordSheet } from "@/components/leads/record/record-sheet";
import { RecordSkeleton } from "@/components/leads/record/record-skeleton";
import { canSee, requireUser } from "@/lib/auth/session";
import { leadIdFrom } from "@/lib/leads/params";

/**
 * A lead opened from the board or the list: the same record, in a sheet over the page (Next's
 * intercepted route). A refresh or a shared link shows it on its own page instead ([id]/page.tsx).
 * Checks the login itself: a slot is rendered on its own, whatever the page beside it checked.
 */
export default function LeadSheet({ params }: { params: Promise<{ id: string }> }) {
  // The sheet reads the address (to stay shut once it isn't the lead's), so it sits inside Suspense too.
  return (
    <Suspense fallback={null}>
      <RecordSheet>
        <Suspense fallback={<RecordSkeleton />}>
          <SheetRecord params={params} />
        </Suspense>
      </RecordSheet>
    </Suspense>
  );
}

async function SheetRecord({ params }: { params: Promise<{ id: string }> }) {
  await connection(); // always at request time
  const user = await requireUser();
  if (!canSee(user, "leads")) return <NotInLeads />;
  const id = leadIdFrom((await params).id);
  if (!id) return <NotInLeads />;
  return <LeadRecordView id={id} viewerId={user.id} variant="sheet" />;
}
