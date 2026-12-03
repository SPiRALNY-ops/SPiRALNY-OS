import { RecordSkeleton } from "@/components/leads/record/record-skeleton";

/** Shown the moment a lead is opened, while its page is fetched (on a slow phone, too). */
export default function Loading() {
  return <RecordSkeleton />;
}
