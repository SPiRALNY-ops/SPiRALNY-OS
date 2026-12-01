"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { FilterChips } from "@/components/analytics/table-tools";
import { leadsHref, type LeadsView } from "@/lib/leads/params";
import { LIST_SORTS, STAGES, type ListSort, type Stage } from "@/lib/leads/types";

/** The list's stage chips and its sort. */
export function ListControls({ view, stageCounts }: { view: LeadsView; stageCounts: Record<string, number> }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const go = (href: string) => startTransition(() => router.replace(href, { scroll: false }));
  const total = Object.values(stageCounts).reduce((a, b) => a + b, 0);
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <FilterChips
          label="Stage"
          value={view.filters.stage ?? "all"}
          onChange={(key) => go(leadsHref(view, { filters: { stage: key === "all" ? null : (key as Stage) }, limit: 0 }))}
          options={[{ key: "all", label: "All", count: total }, ...STAGES.map((s) => ({ key: s.key, label: s.label, count: stageCounts[s.key] ?? 0 }))]}
        />
      </div>
      <label className="relative inline-flex shrink-0 items-center gap-1.5 self-start text-xs text-muted-foreground sm:self-auto">
        Sort by
        <select
          value={view.sort}
          onChange={(e) => go(leadsHref(view, { sort: e.target.value as ListSort, limit: 0 }))}
          className="appearance-none rounded-full border bg-card py-1.5 pr-7 pl-3 text-xs font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          {LIST_SORTS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 size-3.5 text-muted-foreground" />
      </label>
    </div>
  );
}
