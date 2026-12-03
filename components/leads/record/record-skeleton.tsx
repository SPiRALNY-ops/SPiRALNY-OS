import { Skeleton } from "@/components/ui/skeleton";

/** The lead page's shape while it loads: the one-row header, then the three columns (one on phones). */
export function RecordSkeleton() {
  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col lg:h-dvh" aria-label="Loading the lead" aria-busy>
      <div className="flex shrink-0 items-start gap-2 border-b py-2.5 pr-4 pl-2 sm:pr-6 sm:pl-3 lg:pl-4">
        <Skeleton className="size-9 rounded-full" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex min-w-40 flex-1 flex-col gap-1.5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="hidden h-4 w-64 max-w-full sm:block" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-8 w-28 rounded-full" />
            <Skeleton className="h-8 w-20 rounded-full" />
            <Skeleton className="h-8 w-20 rounded-full" />
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-3 sm:px-6 sm:py-4 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:p-6 xl:grid-cols-[280px_minmax(0,1fr)_320px] 2xl:grid-cols-[300px_minmax(0,1fr)_360px] 3xl:grid-cols-[minmax(380px,1fr)_minmax(0,2.4fr)_minmax(440px,1.2fr)]">
        <Skeleton className="hidden rounded-2xl xl:block" />
        <Skeleton className="min-h-80 flex-1 rounded-2xl" />
        <Skeleton className="hidden rounded-2xl lg:block" />
      </div>
    </div>
  );
}
