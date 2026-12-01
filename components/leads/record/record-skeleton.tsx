import { Skeleton } from "@/components/ui/skeleton";

export function RecordSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-label="Loading the lead" aria-busy>
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <div className="flex gap-2">
        <Skeleton className="h-9 w-40 rounded-full" />
        <Skeleton className="h-9 w-24 rounded-full" />
      </div>
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}
