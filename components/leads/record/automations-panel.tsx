"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Workflow } from "lucide-react";
import { toast } from "sonner";
import { stopAutomationRun } from "@/app/(os)/leads/automation-actions";
import { addLeadTag } from "@/app/(os)/leads/message-actions";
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
            <RunRow key={r.id} r={r} personId={id} />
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

function RunRow({ r, personId }: { r: Run; personId: string }) {
  return (
    <li className="flex items-start gap-3 rounded-xl border bg-card p-3 text-sm">
      <Workflow aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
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
        {r.goal?.met ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {r.test ? `They have “${r.goal.tag}”, so this test is ending for them.` : `They have “${r.goal.tag}”, so this is ending for them: nothing more of it is sent.`}
          </p>
        ) : (
          <Actions goal={r.goal ? <MarkGoal personId={personId} tag={r.goal.tag} automation={r.automation} test={r.test} /> : null}>
            <StopRun runId={r.id} label={`Stop ${r.automation} for this lead`} test={r.test} />
          </Actions>
        )}
      </div>
    </li>
  );
}

/** A run's actions: "Stop for this lead" alone, or beside "Mark “…”" when it has a goal (text on one baseline). */
function Actions({ goal, children }: { goal: ReactNode; children: ReactNode }) {
  if (!goal) return children;
  return (
    <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-2">
      {goal}
      {children}
    </div>
  );
}

/**
 * The goal in one click ("Mark “Documents received”"): adds the tag that means it has done its job,
 * which ends it (as adding the tag by hand does). It asks first: once ended, it doesn't start again.
 */
function MarkGoal({ personId, tag, automation, test }: { personId: string; tag: string; automation: string; test: boolean }) {
  const [asking, setAsking] = useState(false);
  const { pending, run } = useLeadAction();
  if (!asking)
    return (
      <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
        Mark “{tag}”
      </Button>
    );
  return (
    <div role="group" aria-label={`Mark “${tag}” for ${automation}`} className="flex basis-full flex-wrap items-center gap-2">
      <span>{test ? `Mark “${tag}”? It ends this test for them.` : `Mark “${tag}”? It ends this for them: nothing more of it is sent.`}</span>
      <Button
        size="sm"
        disabled={pending}
        onClick={() => run(() => addLeadTag({ id: personId, name: tag }), { onOk: () => toast(`Marked “${tag}”`) })}
      >
        Yes, mark it
      </Button>
      <Button size="sm" variant="outline" autoFocus onClick={() => setAsking(false)}>
        Not yet
      </Button>
    </div>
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
