"use client";

import Link from "next/link";
import { CircleCheck, CircleSlash, Clock, OctagonAlert } from "lucide-react";
import { StopRun } from "@/components/leads/record/automations-panel";
import type { RunView } from "@/lib/automations/queries";
import { cn } from "@/lib/utils";

export type LabeledRun = Omit<RunView, "log"> & {
  startedLabel: string;
  finishedLabel: string | null;
  nextLabel: string | null;
  log: (RunView["log"][number] & { label: string })[];
};

const STATUS: Record<RunView["status"], { label: string; Icon: typeof Clock; tone: string }> = {
  active: { label: "In progress", Icon: Clock, tone: "" },
  done: { label: "Finished", Icon: CircleCheck, tone: "" },
  exited: { label: "Stopped", Icon: CircleSlash, tone: "text-muted-foreground" },
  canceled: { label: "Stopped", Icon: CircleSlash, tone: "text-muted-foreground" },
  failed: { label: "Failed", Icon: OctagonAlert, tone: "text-bad" },
};

/** Who has been through it, newest first, each with its own steps. */
export function RunList({ runs }: { runs: LabeledRun[] }) {
  if (!runs.length) return <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody yet. Once it&apos;s in Test or On, everyone it starts for shows here.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {runs.map((r) => {
        const s = STATUS[r.status];
        return (
          <li key={r.id} className="rounded-xl border bg-card p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <Link href={`/leads/${r.personId}`} className="font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {r.personName}
              </Link>
              <span className={cn("inline-flex items-center gap-1 text-xs font-semibold", s.tone)}>
                <s.Icon aria-hidden className="size-3.5" />
                {s.label}
                {r.test && <span className="rounded-full border px-1.5 font-normal">Test</span>}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Started {r.startedLabel}
              {r.nextLabel ? `; next step ${r.nextLabel}` : r.finishedLabel ? `; ended ${r.finishedLabel}` : ""}
              {r.reason && r.status !== "done" ? ` (${r.reason})` : ""}
            </p>
            <details className="group mt-1.5">
              <summary className="inline-flex min-h-6 cursor-pointer list-none items-center text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <span className="group-open:hidden">Show each step</span>
                <span className="hidden group-open:inline">Hide the steps</span>
              </summary>
              <ol className="mt-1.5 flex flex-col gap-1 border-l-2 pl-3">
                {r.log.map((l, i) => (
                  <li key={i} className={cn("text-xs", l.kind === "failed" || l.kind === "missed" ? "text-bad" : undefined)}>
                    <span className="text-muted-foreground">{l.label}: </span>
                    {l.detail}
                  </li>
                ))}
              </ol>
            </details>
            {r.status === "active" && <StopRun runId={r.id} label={`Stop it for ${r.personName}`} test={r.test} />}
          </li>
        );
      })}
    </ul>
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
