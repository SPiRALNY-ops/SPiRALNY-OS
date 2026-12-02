import { Skeleton } from "@/components/ui/skeleton";

/** The lead page's shape while it loads: the header, then the three columns (one on phones). */
export function RecordSkeleton() {
  return (
    <div className="flex min-h-[calc(100svh-3.5rem)] flex-col lg:h-svh lg:min-h-0" aria-label="Loading the lead" aria-busy>
      <div className="border-b px-4 pt-3 pb-4 sm:px-6">
        <Skeleton className="h-4 w-16" />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Skeleton className="size-11 rounded-full" />
          <div className="flex min-w-40 flex-1 flex-col gap-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 w-28 rounded-full" />
            <Skeleton className="h-9 w-20 rounded-full" />
            <Skeleton className="h-9 w-20 rounded-full" />
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 sm:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:p-6 xl:grid-cols-[280px_minmax(0,1fr)_320px] 2xl:grid-cols-[300px_minmax(0,1fr)_360px]">
        <Skeleton className="hidden rounded-2xl xl:block" />
        <Skeleton className="min-h-80 rounded-2xl" />
        <Skeleton className="hidden rounded-2xl lg:block" />
      </div>
    </div>
  );
}
