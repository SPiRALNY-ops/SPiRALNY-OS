"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, LoaderCircle, PhoneCall, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { useEdgeFade } from "@/components/analytics/scroll-row";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import type { Attention } from "@/lib/leads/attention";
import { hasFilters, leadsHref, type LeadsView } from "@/lib/leads/params";
import { LEAD_SOURCES, ORIGINS, PLAN_LABELS, PLANS, STATE_LABELS, STATES, type Filters, type Headline, type Person } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { AddLeadDialog } from "./add-lead-dialog";
import { AutoRefresh } from "./auto-refresh";
import { rememberBoard } from "./board-memory";

/**
 * The Leads page around the board or list: the title, search, filters and Add lead; Board or List;
 * and the few things waiting on the team as chips (each one a filter). On wide screens the page is
 * exactly the window's height and the board's columns scroll on their own. The view lives in the
 * address; the page stays on screen, dimmed, while a new view loads.
 */
export function LeadsFrame({
  view,
  head,
  team,
  viewerId,
  children,
}: {
  view: LeadsView;
  head: Headline;
  team: Person[];
  viewerId: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const go = (href: string) => startTransition(() => router.replace(href, { scroll: false }));
  const here = leadsHref(view);
  useEffect(() => rememberBoard(here), [here]);

  return (
    <div className={cn("flex min-h-[calc(100svh-3.5rem)] flex-col lg:min-h-svh", view.view === "board" && "xl:h-svh")}>
      <div className="border-b bg-background px-4 pt-4 pb-3 sm:px-6 lg:sticky lg:top-0 lg:z-20 lg:px-8 lg:pt-5">
        <PageHeader
          title="Leads"
          info="Everyone who filled a form on spiralny.com (they show up within about a minute), everyone added by hand, texted or called in, and the leads brought over from HighLevel."
          toolbar={
            <>
              {/* On a phone Board/List sits beside the search instead, so the chips have the row. */}
              <ViewSwitch view={view} onChange={go} className="max-sm:hidden" />
              <AttentionChips view={view} head={head} onChange={go} />
              {pending && <LoaderCircle aria-label="Updating" className="size-4 shrink-0 animate-spin text-muted-foreground" />}
            </>
          }
          actions={
            <>
              <SearchBox className="hidden w-64 sm:block 2xl:w-80" value={view.filters.q} onSearch={(q) => go(leadsHref(view, { filters: { q }, limit: 0 }))} />
              <FilterMenu view={view} team={team} onChange={go} />
              <AddLeadDialog team={team} viewerId={viewerId}>
                <Button className="max-sm:size-9 max-sm:px-0">
                  <Plus aria-hidden />
                  <span className="max-sm:sr-only">Add lead</span>
                </Button>
              </AddLeadDialog>
            </>
          }
        />
        <div className="mt-3 flex items-center gap-2 sm:hidden">
          <SearchBox className="flex-1" value={view.filters.q} onSearch={(q) => go(leadsHref(view, { filters: { q }, limit: 0 }))} />
          <ViewSwitch view={view} onChange={go} />
        </div>
        <ActiveFilters view={view} team={team} viewerId={viewerId} onChange={go} />
        {view.filters.show === "waiting" && (
          <p className="mt-2 text-xs text-muted-foreground">New leads nobody has called, texted or emailed yet, counted since {sinceLabel(head.since)}.</p>
        )}
      </div>
      <div aria-busy={pending} className={cn("flex min-h-0 flex-1 flex-col px-4 py-4 transition-opacity sm:px-6 lg:px-8", pending && "opacity-50")}>
        {children}
      </div>
      <AutoRefresh />
    </div>
  );
}

function ViewSwitch({ view, onChange, className }: { view: LeadsView; onChange: (href: string) => void; className?: string }) {
  return (
    <Segmented
      label="Show leads as"
      value={view.view}
      onChange={(v) => onChange(leadsHref(view, { view: v, limit: 0 }))}
      className={className}
      options={[
        { key: "board", label: "Board" },
        { key: "list", label: "List" },
      ]}
    />
  );
}

const sinceLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** What's waiting on the team. Each chip filters the board to those leads; a chip with nothing behind it hides. */
function AttentionChips({ view, head, onChange }: { view: LeadsView; head: Headline; onChange: (href: string) => void }) {
  const [ref, fade] = useEdgeFade<HTMLUListElement>();
  const due = head.dueToday + head.overdue;
  const tasks: [string, boolean] = [due === 1 ? "task " : "tasks ", false];
  // Each label as words, and whether a phone shows them: "1 waiting", "2 unread", "3 due, 1 late".
  const chips: { key: Attention; n: number; words: [string, boolean][]; icon: React.ReactNode }[] = [
    { key: "waiting", n: head.waiting, words: [["waiting", true], [" for a first call", false]], icon: <PhoneCall aria-hidden className="size-3.5" /> },
    {
      key: "unread",
      n: head.unread,
      words: [["unread", true], [head.unread === 1 ? " reply" : " replies", false]],
      icon: <span aria-hidden className="size-2 rounded-full bg-brand" />,
    },
    {
      key: "due",
      n: due,
      words: head.overdue ? [tasks, ["due", true], [`, ${head.overdue} late`, true]] : [tasks, ["due", true], [" today", false]],
      icon: <CalendarClock aria-hidden className="size-3.5" />,
    },
  ];
  const shown = chips.filter((c) => c.n > 0 || view.filters.show === c.key);
  if (!shown.length) return <p className="truncate text-sm text-muted-foreground">Nothing is waiting on you.</p>;
  return (
    <ul ref={ref} aria-label="Waiting on the team" className={cn("no-scrollbar flex min-w-0 gap-1.5 overflow-x-auto py-0.5", fade)}>
      {shown.map((c) => {
        const on = view.filters.show === c.key;
        return (
          <li key={c.key} className="shrink-0">
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onChange(leadsHref(view, { filters: { show: on ? null : c.key }, limit: 0 }))}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-foreground/30",
              )}
            >
              {c.icon}
              <span className="font-semibold tabular">{c.n}</span>
              <span className={on ? "" : "text-muted-foreground"}>
                {c.words.map(([w, phone], i) => (
                  <span key={i} className={phone ? undefined : "max-sm:sr-only"}>
                    {w}
                  </span>
                ))}
              </span>
              {on && <X aria-hidden className="size-3.5" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Searches as you type (after a short pause), by name, email or phone. */
function SearchBox({ value, onSearch, className }: { value: string; onSearch: (q: string) => void; className?: string }) {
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
      className={cn("relative min-w-0", className)}
      onSubmit={(e) => {
        e.preventDefault();
        submit(text);
      }}
    >
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        value={text}
        aria-label="Search leads by name, email or phone"
        placeholder="Search leads"
        autoComplete="off"
        onChange={(e) => {
          const q = e.target.value;
          setText(q);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => submit(q), 350);
        }}
        className="h-9 w-full rounded-full border bg-card pr-3 pl-9 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring [&::-webkit-search-cancel-button]:hidden"
      />
    </form>
  );
}

const assignedLabel = (value: string, team: Person[], viewerId: string) =>
  value === "me" ? "Assigned to me" : value === "none" ? "Not assigned" : `Assigned to ${team.find((t) => t.id === value)?.name ?? (value === viewerId ? "me" : "a former teammate")}`;

/** Plan, source, state, how they came in and who has them; each choice applies at once. */
function FilterMenu({ view, team, onChange }: { view: LeadsView; team: Person[]; onChange: (href: string) => void }) {
  const f = view.filters;
  const count = [f.plan, f.source, f.state, f.origin, f.assigned].filter(Boolean).length;
  const set = (change: Partial<Filters>) => onChange(leadsHref(view, { filters: change, limit: 0 }));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="relative max-sm:size-9 max-sm:px-0">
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

/** The search and filters that are on, each with a way to take it off (the chips above show their own). */
function ActiveFilters({ view, team, viewerId, onChange }: { view: LeadsView; team: Person[]; viewerId: string; onChange: (href: string) => void }) {
  const f = view.filters;
  if (!hasFilters({ ...f, show: null })) return null;
  const chips: { key: keyof Filters; label: string }[] = [];
  if (f.q.trim()) chips.push({ key: "q", label: `“${f.q.trim()}”` });
  if (f.assigned) chips.push({ key: "assigned", label: assignedLabel(f.assigned, team, viewerId) });
  if (f.plan) chips.push({ key: "plan", label: PLAN_LABELS[f.plan] });
  if (f.source) chips.push({ key: "source", label: LEAD_SOURCES.find((s) => s.key === f.source)!.label });
  if (f.state) chips.push({ key: "state", label: STATE_LABELS[f.state] });
  if (f.origin) chips.push({ key: "origin", label: ORIGINS.find((o) => o.key === f.origin)!.chip });
  if (f.tag) chips.push({ key: "tag", label: `Tagged “${f.tag}”` });
  const clear = (key: keyof Filters) => onChange(leadsHref(view, { filters: { [key]: key === "q" ? "" : null }, limit: 0 }));
  return (
    <ul aria-label="Filters on" className="mt-2.5 flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        <li key={c.key}>
          <button
            type="button"
            onClick={() => clear(c.key)}
            className="inline-flex min-h-6 items-center gap-1 rounded-full bg-muted py-0.5 pr-1.5 pl-2.5 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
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
          onClick={() => onChange(leadsHref(view, { filters: { q: "", plan: null, source: null, state: null, origin: null, tag: null, assigned: null, show: null }, limit: 0 }))}
          className="min-h-6 rounded-full px-2 py-0.5 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          Clear all
        </button>
      </li>
    </ul>
  );
}

