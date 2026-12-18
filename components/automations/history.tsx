"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { ChevronDown, CircleCheck, CircleDashed, CircleSlash, CircleStop, Clock, Loader2, OctagonAlert } from "lucide-react";
import { toast } from "sonner";
import { stopAutomationRun } from "@/app/(os)/leads/automation-actions";
import { automationRunsAction } from "@/app/(os)/settings/automation-actions";
import { useEdgeFade } from "@/components/analytics/scroll-row";
import { actionFailed, useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import type { Goal } from "@/lib/automations/definition";
import type { LabeledRun } from "@/lib/automations/queries";
import { RUN_FILTERS, RUN_PAGE, runGroup, runGroupWords, type RunFilter, type RunTotals } from "@/lib/automations/run-filters";
import { cn } from "@/lib/utils";

export type { LabeledRun };

const ICONS: Record<Exclude<RunFilter, "all">, { Icon: typeof Clock; tone: string }> = {
  active: { Icon: Clock, tone: "" },
  reached: { Icon: CircleCheck, tone: "" },
  finished: { Icon: CircleCheck, tone: "" },
  stopped: { Icon: CircleSlash, tone: "text-muted-foreground" },
  failed: { Icon: OctagonAlert, tone: "text-bad" },
};

/**
 * Who has been through it, newest first, each with how it ended (in the automation's own words when it
 * has a goal: "Sent the documents back", "Nothing back after 10 days"), what it did last, and its steps.
 * The chips show one group at a time, counted over everyone; each group loads from the server. Rows on
 * one surface, like "Every step taken": two lines each, the steps (and Stop) behind the row's chevron.
 */
export function RunList({ automationKey, initial, totals, goal }: { automationKey: string; initial: LabeledRun[]; totals: RunTotals; goal: Goal | null }) {
  const [filter, setFilter] = useState<RunFilter>("all");
  const [lists, setLists] = useState<Partial<Record<RunFilter, LabeledRun[]>>>({ all: initial });
  const [seen, setSeen] = useState(initial);
  const [pending, start] = useTransition();
  const [rowRef, fade] = useEdgeFade<HTMLDivElement>();
  // The page was read again (a switch, a Stop): start over from what it read.
  if (seen !== initial) {
    setSeen(initial);
    setLists({ all: initial });
  }
  const runs = lists[filter];

  const load = (f: RunFilter, offset: number) =>
    start(async () => {
      try {
        const r = await automationRunsAction({ key: automationKey, filter: f, offset });
        if (!r) return;
        if (!r.ok) return void toast.error(r.error);
        setLists((prev) => ({ ...prev, [f]: offset ? [...(prev[f] ?? []), ...r.runs] : r.runs }));
      } catch (error) {
        actionFailed(error);
      }
    });
  // A group not loaded yet loads when it's chosen.
  useEffect(() => {
    if (!lists[filter]) load(filter, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, lists]);

  if (!totals.all) return <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody yet. Once it&apos;s in Test or On, everyone it starts for shows here.</p>;
  const chips = RUN_FILTERS.filter((f) => f === "all" || f === filter || totals[f] > 0);
  const total = totals[filter];
  return (
    <div className="flex flex-col gap-3">
      {chips.length > 2 && (
        // One row; on a phone it scrolls sideways and fades at the hidden edge.
        <div ref={rowRef} className={cn("no-scrollbar -mx-1 overflow-x-auto px-1 py-0.5", fade)}>
          <div role="group" aria-label="Show who" className="flex w-max gap-2">
            {chips.map((f) => {
              const on = f === filter;
              return (
                <button
                  key={f}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter(f)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                    on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-foreground/30",
                  )}
                >
                  {runGroupWords(f, goal)}
                  <span className={cn("tabular", on ? undefined : "text-muted-foreground")}>{totals[f].toLocaleString("en-US")}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {!runs ? (
        <p aria-busy="true" className="inline-flex items-center gap-2 p-3 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin" />
          Loading…
        </p>
      ) : !runs.length ? (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody here now.</p>
      ) : (
        <ul data-runs className="flex flex-col divide-y rounded-2xl border bg-card">
          {runs.map((r) => (
            <RunRow key={r.id} r={r} goal={goal} />
          ))}
        </ul>
      )}
      {runs && runs.length < total && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" disabled={pending} onClick={() => load(filter, runs.length)}>
            {pending && <Loader2 aria-hidden className="size-4 animate-spin" />}
            Show {Math.min(RUN_PAGE, total - runs.length)} more
          </Button>
          <span className="text-sm text-muted-foreground">
            Showing the newest {runs.length.toLocaleString("en-US")} of {total.toLocaleString("en-US")}.
          </span>
        </div>
      )}
    </div>
  );
}

/** "Tue, Dec 15, 4:39 PM" after a start on Tue, Dec 15 reads "4:39 PM": the day isn't said twice. */
function sameDay(started: string, label: string): string {
  const day = (l: string) => l.slice(0, l.lastIndexOf(", "));
  return day(label) && day(label) === day(started) ? label.slice(label.lastIndexOf(", ") + 2) : label;
}

function RunRow({ r, goal }: { r: LabeledRun; goal: Goal | null }) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const { pending, run } = useLeadAction();
  const group = runGroup(r);
  const { Icon, tone } = group === "finished" && goal ? { Icon: CircleDashed, tone: "" } : ICONS[group];
  // A run that reached the goal keeps the words it reached it with.
  const words = group === "reached" ? r.reason! : group === "stopped" ? "Stopped" : runGroupWords(group, goal);
  const steps = `run-${r.id}-steps`;
  return (
    <li className="text-sm">
      <div className="flex items-start gap-3 px-3 py-2.5">
        {/* Line one: who, and how it went; line two: when, and what it did last. */}
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3">
            <Link href={`/leads/${r.personId}`} className="min-w-0 font-semibold break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
              {r.personName}
            </Link>
            <span className={cn("inline-flex items-center gap-1 text-xs font-semibold", tone)}>
              <Icon aria-hidden className="size-3.5 shrink-0 self-center" />
              {words}
              {r.test && <span className="ml-0.5 rounded-full border px-1.5 font-normal">Test</span>}
            </span>
          </p>
          {/* On a phone what it did last waits behind the chevron (it's the last of its steps), so the row stays short. */}
          <p className="mt-0.5 text-xs break-words text-muted-foreground">
            Started {r.startedLabel}
            {r.nextLabel ? `; next step ${sameDay(r.startedLabel, r.nextLabel)}` : r.finishedLabel ? `; ended ${sameDay(r.startedLabel, r.finishedLabel)}` : ""}
            {r.reason && (group === "stopped" || group === "failed") ? ` (${r.reason})` : ""}.
            {r.last && <span className="hidden text-foreground sm:inline"> Last: {r.last}</span>}
          </p>
        </div>
        {/* The row's own actions, quiet: stop a run still going (asks first), and its steps. */}
        {r.status === "active" && (
          <button
            type="button"
            aria-label={`Stop it for ${r.personName}`}
            title="Stop it for this lead"
            aria-expanded={stopping}
            onClick={() => setStopping(true)}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <CircleStop aria-hidden className="size-4" />
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? steps : undefined}
          aria-label={`${open ? "Hide" : "Show"} each step for ${r.personName}`}
          title={open ? "Hide the steps" : "Show each step"}
          onClick={() => setOpen((v) => !v)}
          className="-mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronDown aria-hidden className={cn("size-4 transition-transform", open && "rotate-180")} />
        </button>
      </div>
      {stopping && r.status === "active" && (
        <div role="group" aria-label={`Stop it for ${r.personName}`} className="flex flex-wrap items-center gap-2 px-3 pb-3">
          <span>{r.test ? "Stop this test for them?" : "Stop it for this lead? Nothing else of it will be sent to them."}</span>
          <span className="flex gap-2">
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                run(() => stopAutomationRun({ runId: r.id }), {
                  onOk: () => {
                    setStopping(false);
                    toast("Stopped for this lead");
                  },
                })
              }
            >
              Stop it
            </Button>
            <Button size="sm" variant="outline" onClick={() => setStopping(false)}>
              Keep it
            </Button>
          </span>
        </div>
      )}
      {open && (
        <ol id={steps} className="mx-3 mb-3 flex flex-col gap-1 border-l-2 pl-3">
          {r.log.map((l, i) => (
            <li key={i} className={cn("text-xs", l.kind === "failed" || l.kind === "missed" ? "text-bad" : undefined)}>
              <span className="text-muted-foreground">{l.label}: </span>
              {l.detail}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/** Every step taken, across everyone, newest first: what was sent, skipped, waited for. */
export function StepLog({ runs }: { runs: LabeledRun[] }) {
  const lines = runs
    .flatMap((r) => r.log.map((l) => ({ ...l, person: r.personName, personId: r.personId, test: r.test })))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 300);
  if (!lines.length)
    return (
      <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
        Nothing yet. Switch it to Test to see what it would do for real leads, or try it on one lead.
      </p>
    );
  return (
    <ol className="flex flex-col divide-y rounded-2xl border bg-card">
      {lines.map((l, i) => (
        <li key={i} className="flex flex-col gap-0.5 px-3 py-2.5 text-sm sm:flex-row sm:items-baseline sm:gap-3">
          <span className="shrink-0 text-xs text-muted-foreground sm:w-40">{l.label}</span>
          <span className="min-w-0 flex-1 break-words">
            <Link href={`/leads/${l.personId}`} className="font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
              {l.person}
            </Link>
            {l.test ? " (test)" : ""}: <span className={cn(l.kind === "failed" || l.kind === "missed" ? "text-bad" : undefined)}>{l.detail}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
