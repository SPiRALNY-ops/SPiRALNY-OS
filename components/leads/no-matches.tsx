import Link from "next/link";
import { hasFilters, leadsHref, type LeadsView } from "@/lib/leads/params";

/** A search or filter that found nobody, said in words, with the way back. */
export function NoMatches({ view }: { view: LeadsView }) {
  const q = view.filters.q.trim();
  const clearAll = leadsHref(view, { filters: { q: "", plan: null, source: null, state: null, origin: null, tag: null, assigned: null, show: null, stage: null }, limit: 0 });
  return (
    <div role="status" className="flex flex-col items-start gap-3 rounded-2xl border bg-card p-6 sm:p-8">
      <p className="font-semibold">{q ? `No one matches “${q}”` : "No one matches these filters"}</p>
      <p className="max-w-prose text-sm text-muted-foreground">
        {q ? "Search looks at names, emails and phone numbers of everyone in Leads." : "Take a filter off, or clear them all."}
      </p>
      <div className="flex flex-wrap gap-2">
        {q && hasFilters({ ...view.filters, q: "" }) && (
          <Link href={leadsHref(view, { filters: { q: "" }, limit: 0 })} className={pillLink}>
            Clear the search
          </Link>
        )}
        <Link href={clearAll} className={pillLink}>
          {q && !hasFilters({ ...view.filters, q: "" }) ? "Clear the search" : "Clear all filters"}
        </Link>
      </div>
    </div>
  );
}

const pillLink =
  "inline-flex h-9 items-center rounded-full border px-4 text-sm font-semibold transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
