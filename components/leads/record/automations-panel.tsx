"use client";

import { useState } from "react";
import Link from "next/link";
import { Workflow } from "lucide-react";
import { toast } from "sonner";
import { stopAutomationRun } from "@/app/(os)/leads/automation-actions";
import { Button } from "@/components/ui/button";
import type { PersonRun } from "@/lib/automations/queries";
import { useLeadAction } from "../use-lead-action";
import { StepWords } from "@/components/automations/step-words";

type Run = PersonRun & { nextLabel: string | null };

/**
 * The automations going on for this lead right now: what each does next and when, and a way to stop
 * one for this lead (it asks first). Shown only when there are any.
 */
export function AutomationsPanel({ id, runs, earlier }: { id: string; runs: Run[]; earlier: number }) {
  if (!runs.length && !earlier) return null;
  return (
    <section aria-labelledby={`automations-${id}`} className="flex flex-col gap-3">
      <h3 id={`automations-${id}`} className="sr-only">
        Automations
      </h3>
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">None going on now.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {runs.map((r) => (
            <RunRow key={r.id} r={r} />
          ))}
        </ul>
      )}
      {earlier > 0 && (
        <p className="text-xs text-muted-foreground">
          {earlier} earlier {earlier === 1 ? "automation" : "automations"} finished or stopped; History says what they did.
        </p>
      )}
    </section>
  );
}

function RunRow({ r }: { r: Run }) {
  return (
    <li className="flex items-start gap-3 rounded-xl border bg-card p-3 text-sm">
      <Workflow aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <Link href={`/settings/automations/${r.key}`} className="font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            {r.automation}
          </Link>
          {r.test && <span className="rounded-full border px-1.5 text-xs">Test: sends nothing</span>}
        </p>
        <p className="mt-0.5 text-muted-foreground">
          {r.next ? (
            <>
              Next: <StepWords text={r.next} />
            </>
          ) : (
            "Finishing up"
          )}
          {r.nextLabel ? `, ${r.nextLabel}` : ""}.
        </p>
        <StopRun runId={r.id} label={`Stop ${r.automation} for this lead`} test={r.test} />
      </div>
    </li>
  );
}

/** "Stop for this lead", which asks first (a test run has nothing to stop sending, and says so). */
export function StopRun({ runId, label, test }: { runId: string; label: string; test: boolean }) {
  const [asking, setAsking] = useState(false);
  const { pending, run } = useLeadAction();
  if (!asking)
    return (
      <button
        type="button"
        onClick={() => setAsking(true)}
        className="mt-1 inline-flex min-h-6 items-center text-xs font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        Stop for this lead
      </button>
    );
  return (
    <div role="group" aria-label={label} className="mt-2 flex flex-wrap items-center gap-2">
      <span>{test ? "Stop this test for them?" : "Stop it for this lead? Nothing else of it will be sent to them."}</span>
      <Button size="sm" disabled={pending} onClick={() => run(() => stopAutomationRun({ runId }), { onOk: () => toast("Stopped for this lead") })}>
        Stop it
      </Button>
      <Button size="sm" variant="outline" onClick={() => setAsking(false)}>
        Keep it
      </Button>
    </div>
  );
}
