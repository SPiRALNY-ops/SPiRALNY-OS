"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, LoaderCircle, PhoneCall, Plus, Reply, Search, SlidersHorizontal, X } from "lucide-react";
import { useEdgeFade } from "@/components/analytics/scroll-row";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { ChoiceSelect, type Choice } from "@/components/ui/choice-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { formatFull } from "@/lib/format";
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
  tags,
  viewerId,
  children,
}: {
  view: LeadsView;
  head: Headline;
  team: Person[];
  /** Tags someone on the board has (Filters → Tag). */
  tags: string[];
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
              <SearchBox className="hidden w-36 sm:block 2xl:w-44 3xl:w-72" value={view.filters.q} onSearch={(q) => go(leadsHref(view, { filters: { q }, limit: 0 }))} />
              <FilterMenu view={view} team={team} tags={tags} onChange={go} />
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
        <ActiveFilters view={view} team={team} tags={tags} viewerId={viewerId} onChange={go} />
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
  const due = head.due;
  // Each label as words, and where they show: everywhere, in full from 1800 wide, or in short below
  // that (where four chips share the row with the search): "9 to call", "1 unread", "3 to answer",
  // "4 due, 1 late". The words not shown are display:none, so the chip's spoken name is exactly what it
  // shows (voice control: "click 9 to call"); the full sentence is its tooltip and description. No
  // sr-only text: inside this scrolling row it reached past the clipping and widened phones.
  type Word = [string, "all" | "wide" | "short"];
  const tasks: Word = [due === 1 ? "lead with a task " : "leads with tasks ", "wide"];
  const chips: { key: Attention; n: number; words: Word[]; icon: React.ReactNode }[] = [
    { key: "waiting", n: head.waiting, words: [["waiting for a first call", "wide"], ["to call", "short"]], icon: <PhoneCall aria-hidden className="size-3.5" /> },
    {
      key: "unread",
      n: head.unread,
      words: [["unread", "all"], [head.unread === 1 ? " reply" : " replies", "wide"]],
      icon: <span aria-hidden className="size-2 rounded-full bg-brand" />,
    },
    {
      key: "reply",
      n: head.needsReply,
      words: [[head.needsReply === 1 ? "needs a reply" : "need a reply", "wide"], ["to answer", "short"]],
      icon: <Reply aria-hidden className="size-3.5" />,
    },
    {
      key: "due",
      n: due,
      // All of them late: "1 late", never "1 due, 1 late" (which reads as two leads).
      words:
        head.overdue && head.overdue >= due
          ? [tasks, ["overdue", "wide"], ["late", "short"]]
          : head.overdue
            ? [tasks, ["due", "all"], [`, ${head.overdue} late`, "all"]]
            : [tasks, ["due", "all"], [" today", "wide"]],
      icon: <CalendarClock aria-hidden className="size-3.5" />,
    },
  ];
  const shown = chips.filter((c) => c.n > 0 || view.filters.show === c.key);
  if (!shown.length) return <p className="truncate text-sm text-muted-foreground">Nothing is waiting on you.</p>;
  return (
    // `relative`: nothing inside can reach past the row's own clipping and widen a phone's page.
    <ul ref={ref} aria-label="Waiting on the team" className={cn("no-scrollbar relative flex min-w-0 gap-1.5 overflow-x-auto py-0.5", fade)}>
      {shown.map((c) => {
        const on = view.filters.show === c.key;
        const full = `${formatFull(c.n)} ${c.words.filter(([, w]) => w !== "short").map(([t]) => t).join("")}`;
        return (
          // On a phone only two or three chips fit: a late task comes first there, where it's seen.
          <li key={c.key} className={cn("shrink-0", c.key === "due" && head.overdue > 0 && "max-sm:-order-1")}>
            <button
              type="button"
              aria-pressed={on}
              title={full}
              onClick={() => onChange(leadsHref(view, { filters: { show: on ? null : c.key }, limit: 0 }))}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-foreground/30",
              )}
            >
              {c.icon}
              <span className="font-semibold tabular">{formatFull(c.n)}</span>
              <span className={on ? "" : "text-muted-foreground"}>
                {c.words.map(([w, where], i) => (
                  <span key={i} className={where === "short" ? "3xl:hidden" : where === "wide" ? "hidden 3xl:inline" : undefined}>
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
  // (Compared trimmed: the address keeps the search without its spaces, so "ui check " coming back
  // as "ui check" is the same search, and the box mustn't be reset under someone still typing.)
  useEffect(() => {
    if (value.trim() !== last.current.trim()) {
      last.current = value;
      setText(value);
    }
  }, [value]);
  // A search still waiting when the board goes (a card opened mid-typing) must not bring the board back.
  useEffect(() => () => window.clearTimeout(timer.current), []);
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
        spellCheck={false}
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
function FilterMenu({ view, team, tags, onChange }: { view: LeadsView; team: Person[]; tags: string[]; onChange: (href: string) => void }) {
  const f = view.filters;
  const count = [f.plan, f.source, f.state, f.origin, f.tag, f.assigned].filter(Boolean).length;
  // ?tag= is matched in any case: show the tag's own spelling, and keep one typed in the address that no lead has.
  const tagShown = f.tag ? (tags.find((t) => t.toLowerCase() === f.tag!.toLowerCase()) ?? f.tag) : "";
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
          <FilterSelect
            label="Assigned to"
            value={f.assigned ?? ""}
            onChange={(v) => set({ assigned: v || null })}
            choices={[
              { value: "", label: "Anyone" },
              { value: "me", label: "Me" },
              { value: "none", label: "Not assigned" },
              ...team.map((t, i) => ({ value: t.id, label: t.name, separated: i === 0 })),
            ]}
          />
          <FilterSelect
            label="Plan"
            value={f.plan ?? ""}
            onChange={(v) => set({ plan: (v || null) as Filters["plan"] })}
            choices={[{ value: "", label: "Any plan" }, ...PLANS.map((p) => ({ value: p, label: PLAN_LABELS[p] }))]}
          />
          <FilterSelect
            label="Source"
            value={f.source ?? ""}
            onChange={(v) => set({ source: (v || null) as Filters["source"] })}
            choices={[{ value: "", label: "Any source" }, ...LEAD_SOURCES.map((s) => ({ value: s.key, label: s.label }))]}
          />
          <FilterSelect
            label="State"
            value={f.state ?? ""}
            onChange={(v) => set({ state: (v || null) as Filters["state"] })}
            choices={[{ value: "", label: "Any state" }, ...STATES.map((s) => ({ value: s, label: STATE_LABELS[s] }))]}
          />
          <FilterSelect
            label="Came in through"
            value={f.origin ?? ""}
            onChange={(v) => set({ origin: (v || null) as Filters["origin"] })}
            choices={[{ value: "", label: "Any way" }, ...ORIGINS.map((o) => ({ value: o.key, label: o.label }))]}
          />
          {(tags.length > 0 || f.tag) && <TagFilter tags={tags} value={tagShown} onChange={(tag) => set({ tag })} />}
          {count > 0 && (
            <button
              type="button"
              onClick={() => set({ plan: null, source: null, state: null, origin: null, tag: null, assigned: null })}
              className="self-start rounded-full px-1 text-sm font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              Clear {count === 1 ? "the filter" : `these ${count} filters`}
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Tag: found by typing (HighLevel brought dozens), never a long list over the other filters. */
function TagFilter({ tags, value, onChange }: { tags: string[]; value: string; onChange: (tag: string | null) => void }) {
  const [text, setText] = useState("");
  const q = text.trim().toLowerCase();
  const matches = q ? tags.filter((t) => t.toLowerCase().includes(q)).slice(0, 6) : [];
  return (
    <div className="flex flex-col gap-1">
      {value ? <span className="text-sm font-medium">Tag</span> : <label htmlFor="filter-tag" className="text-sm font-medium">Tag</label>}
      {value ? (
        <div className="flex h-9 items-center gap-2 rounded-md border bg-card pr-1 pl-3 text-sm dark:bg-input/30">
          <span className="min-w-0 flex-1 truncate">{value}</span>
          <button
            type="button"
            aria-label={`Any tag, not just “${value}”`}
            onClick={() => onChange(null)}
            className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      ) : (
        <>
          <input
            id="filter-tag"
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0]) {
                e.preventDefault();
                onChange(matches[0]);
              }
            }}
            placeholder={`Type to find one of ${formatFull(tags.length)}`}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={q ? "filter-tag-found" : undefined}
            className="h-9 w-full rounded-md border bg-card px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:bg-input/30"
          />
          {q && (
            <p id="filter-tag-found" className="text-xs text-muted-foreground" aria-live="polite">
              {matches.length ? `${matches.length === 6 ? "The first 6" : matches.length} found` : "No tag has those words."}
            </p>
          )}
          {matches.length > 0 && (
            <ul className="flex flex-col">
              {matches.map((t) => (
                <li key={t}>
                  <button
                    type="button"
                    onClick={() => onChange(t)}
                    className="w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {t}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function FilterSelect({ label, value, onChange, choices }: { label: string; value: string; onChange: (v: string) => void; choices: Choice[] }) {
  const id = `filter-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <ChoiceSelect id={id} value={value} onChange={onChange} choices={choices} />
    </div>
  );
}

/** The search and filters that are on, each with a way to take it off (the chips above show their own). */
function ActiveFilters({ view, team, tags, viewerId, onChange }: { view: LeadsView; team: Person[]; tags: string[]; viewerId: string; onChange: (href: string) => void }) {
  const f = view.filters;
  if (!hasFilters({ ...f, show: null })) return null;
  const chips: { key: keyof Filters; label: string }[] = [];
  if (f.q.trim()) chips.push({ key: "q", label: `“${f.q.trim()}”` });
  if (f.assigned) chips.push({ key: "assigned", label: assignedLabel(f.assigned, team, viewerId) });
  if (f.plan) chips.push({ key: "plan", label: PLAN_LABELS[f.plan] });
  if (f.source) chips.push({ key: "source", label: LEAD_SOURCES.find((s) => s.key === f.source)!.label });
  if (f.state) chips.push({ key: "state", label: STATE_LABELS[f.state] });
  if (f.origin) chips.push({ key: "origin", label: ORIGINS.find((o) => o.key === f.origin)!.chip });
  // The tag's own spelling, not the address's (?tag= matches in any case).
  if (f.tag) chips.push({ key: "tag", label: `Tagged “${tags.find((t) => t.toLowerCase() === f.tag!.toLowerCase()) ?? f.tag}”` });
  const clear = (key: keyof Filters) => onChange(leadsHref(view, { filters: { [key]: key === "q" ? "" : null }, limit: 0 }));
  return (
    <ul aria-label="Filters on" className="mt-2.5 flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        // A long search typed without spaces is cut short (it's in the box above, whole), never wider than a phone.
        <li key={c.key} className="max-w-full min-w-0">
          <button
            type="button"
            onClick={() => clear(c.key)}
            title={c.label}
            className="inline-flex min-h-6 max-w-full items-center gap-1 rounded-full bg-muted py-0.5 pr-1.5 pl-2.5 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="min-w-0 truncate">{c.label}</span>
            <X aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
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

