"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { hasFilters, leadsHref, type LeadsView } from "@/lib/leads/params";
import { LEAD_SOURCES, ORIGINS, PLAN_LABELS, PLANS, STATE_LABELS, STATES, type Filters, type Person } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { AddLeadDialog } from "./add-lead-dialog";
import { AutoRefresh } from "./auto-refresh";

/**
 * The Leads page's one control row, kept in view while scrolling: Board or List, search, filters
 * and Add lead. The view lives in the address (built from /leads, never read from it: while a lead
 * is open over the board the address is the lead's). The page stays on screen, dimmed, while a new
 * view loads.
 */
export function LeadsFrame({
  view,
  team,
  viewerId,
  children,
}: {
  view: LeadsView;
  team: Person[];
  viewerId: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const go = (href: string) => startTransition(() => router.replace(href, { scroll: false }));

  return (
    <div className="flex flex-col gap-5">
      <div className="sticky top-14 z-20 -mx-4 border-b bg-background px-4 py-2.5 sm:-mx-6 sm:px-6 lg:top-0 lg:-mx-10 lg:px-10">
        <div className="flex items-center gap-2">
          <nav aria-label="Leads views" className="shrink-0 rounded-full border bg-card p-1 shadow-xs">
            <ul className="flex">
              {(["board", "list"] as const).map((v) => (
                <li key={v}>
                  <Link
                    href={leadsHref(view, { view: v, limit: 0 })}
                    scroll={false}
                    aria-current={view.view === v ? "page" : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      go(leadsHref(view, { view: v, limit: 0 }));
                    }}
                    className={cn(
                      "block rounded-full px-3 py-1 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                      view.view === v ? "bg-primary font-semibold text-primary-foreground" : "font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {v === "board" ? "Board" : "List"}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <SearchBox value={view.filters.q} onSearch={(q) => go(leadsHref(view, { filters: { q }, limit: 0 }))} />

          {pending && <LoaderCircle aria-label="Updating" className="size-4 shrink-0 animate-spin text-muted-foreground" />}

          <FilterMenu view={view} team={team} onChange={go} />
          <AddLeadDialog team={team} viewerId={viewerId}>
            <Button className="shrink-0 max-sm:size-9 max-sm:px-0">
              <Plus aria-hidden />
              <span className="max-sm:sr-only">Add lead</span>
            </Button>
          </AddLeadDialog>
        </div>
        <ActiveFilters view={view} team={team} viewerId={viewerId} onChange={go} />
      </div>
      <div aria-busy={pending} className={cn("flex flex-col gap-5 transition-opacity", pending && "opacity-50")}>
        {children}
      </div>
      <AutoRefresh />
    </div>
  );
}

/** Searches as you type (after a short pause), by name, email or phone. */
function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState(value);
  const last = useRef(value);
  const timer = useRef<number | undefined>(undefined);
  // A new view from elsewhere (a filter chip, Back) shows its own search.
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(value);
    }
  }, [value]);
  const submit = (q: string) => {
    window.clearTimeout(timer.current);
    if (q.trim() === last.current.trim()) return;
    last.current = q;
    onSearch(q);
  };
  return (
    <form
      role="search"
      className="relative min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        submit(text);
      }}
    >
      <label htmlFor="leads-search" className="sr-only">
        Search leads by name, email or phone
      </label>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        id="leads-search"
        type="search"
        value={text}
        placeholder="Search leads"
        autoComplete="off"
        onChange={(e) => {
          const q = e.target.value;
          setText(q);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => submit(q), 350);
        }}
        className="h-9 w-full rounded-full border bg-card pr-3 pl-9 text-sm shadow-xs placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring [&::-webkit-search-cancel-button]:hidden"
      />
    </form>
  );
}

const assignedLabel = (value: string, team: Person[], viewerId: string) =>
  value === "me" ? "Assigned to me" : value === "none" ? "Not assigned" : `Assigned to ${team.find((t) => t.id === value)?.name ?? (value === viewerId ? "me" : "a former teammate")}`;

/** Plan, source, state and who it's assigned to; each choice applies at once. */
function FilterMenu({ view, team, onChange }: { view: LeadsView; team: Person[]; onChange: (href: string) => void }) {
  const f = view.filters;
  const count = [f.plan, f.source, f.state, f.origin, f.assigned].filter(Boolean).length;
  const set = (change: Partial<Filters>) => onChange(leadsHref(view, { filters: change, limit: 0 }));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="relative shrink-0 max-sm:size-9 max-sm:px-0">
          <SlidersHorizontal aria-hidden />
          <span className="max-sm:sr-only">Filters</span>
          {/* The spoken name is what's shown ("Filters 2"), plus " on". */}
          {count > 0 && (
            <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground max-sm:absolute max-sm:-top-1 max-sm:-right-1">
              {count}
              <span className="sr-only"> on</span>
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="flex flex-col gap-3">
          <FilterSelect label="Plan" value={f.plan ?? ""} onChange={(v) => set({ plan: (v || null) as Filters["plan"] })}>
            <option value="">Any plan</option>
            {PLANS.map((p) => (
              <option key={p} value={p}>
                {PLAN_LABELS[p]}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="Source" value={f.source ?? ""} onChange={(v) => set({ source: (v || null) as Filters["source"] })}>
            <option value="">Any source</option>
            {LEAD_SOURCES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="State" value={f.state ?? ""} onChange={(v) => set({ state: (v || null) as Filters["state"] })}>
            <option value="">Any state</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {STATE_LABELS[s]}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="Came in through" value={f.origin ?? ""} onChange={(v) => set({ origin: (v || null) as Filters["origin"] })}>
            <option value="">Any way</option>
            {ORIGINS.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="Assigned to" value={f.assigned ?? ""} onChange={(v) => set({ assigned: v || null })}>
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="none">Not assigned</option>
            {team.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </FilterSelect>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function FilterSelect({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 rounded-lg border bg-background px-2.5 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      >
        {children}
      </select>
    </label>
  );
}

/** The filters that are on, each with a way to take it off. */
function ActiveFilters({ view, team, viewerId, onChange }: { view: LeadsView; team: Person[]; viewerId: string; onChange: (href: string) => void }) {
  const f = view.filters;
  if (!hasFilters(f)) return null;
  const chips: { key: keyof Filters; label: string }[] = [];
  if (f.q.trim()) chips.push({ key: "q", label: `“${f.q.trim()}”` });
  if (f.plan) chips.push({ key: "plan", label: PLAN_LABELS[f.plan] });
  if (f.source) chips.push({ key: "source", label: LEAD_SOURCES.find((s) => s.key === f.source)!.label });
  if (f.state) chips.push({ key: "state", label: STATE_LABELS[f.state] });
  if (f.origin) chips.push({ key: "origin", label: ORIGINS.find((o) => o.key === f.origin)!.chip });
  if (f.assigned) chips.push({ key: "assigned", label: assignedLabel(f.assigned, team, viewerId) });
  const clear = (key: keyof Filters) => onChange(leadsHref(view, { filters: { [key]: key === "q" ? "" : null }, limit: 0 }));
  return (
    <ul aria-label="Filters on" className="mt-2 flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        <li key={c.key}>
          <button
            type="button"
            onClick={() => clear(c.key)}
            className="inline-flex items-center gap-1 rounded-full border bg-card py-0.5 pr-1.5 pl-2.5 text-xs font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            {c.label}
            <X aria-hidden className="size-3.5 text-muted-foreground" />
            <span className="sr-only">(remove this filter)</span>
          </button>
        </li>
      ))}
      <li>
        <button
          type="button"
          onClick={() => onChange(leadsHref(view, { filters: { q: "", plan: null, source: null, state: null, origin: null, assigned: null }, limit: 0 }))}
          className="rounded-full px-2 py-0.5 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          Clear all
        </button>
      </li>
    </ul>
  );
}
