import { Skeleton } from "@/components/ui/skeleton";

/** The lead page's shape while it loads: the two-row header, then the three columns (one on phones). */
export function RecordSkeleton() {
  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col lg:h-dvh" aria-label="Loading the lead" aria-busy>
      <div className="flex shrink-0 items-start gap-2 border-b py-2.5 pr-4 pl-2 sm:pr-6 sm:pl-3 lg:pl-4">
        <Skeleton className="size-9 rounded-full" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <Skeleton className="hidden size-8 rounded-full sm:block" />
            <Skeleton className="h-6 w-48 flex-1 basis-48 sm:flex-none" />
            <div className="flex gap-2 sm:ml-auto">
              <Skeleton className="h-8 w-28 rounded-full" />
              <Skeleton className="h-8 w-24 rounded-full" />
              <Skeleton className="h-8 w-20 rounded-full" />
            </div>
          </div>
          <Skeleton className="hidden h-6 w-72 max-w-full sm:ml-[2.625rem] sm:block" />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-3 sm:px-6 sm:py-4 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:p-6 xl:grid-cols-[296px_minmax(0,1fr)_300px] 2xl:grid-cols-[320px_minmax(0,1fr)_360px] 3xl:grid-cols-[minmax(380px,1fr)_minmax(0,2.4fr)_minmax(440px,1.2fr)]">
        <Skeleton className="hidden rounded-2xl xl:block" />
        <Skeleton className="min-h-80 flex-1 rounded-2xl" />
        <Skeleton className="hidden rounded-2xl lg:block" />
      </div>
    </div>
  );
}
