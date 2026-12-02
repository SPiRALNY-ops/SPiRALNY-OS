"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { setAutomationMode } from "@/app/(os)/settings/automation-actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { describeTrigger } from "@/lib/automations/describe";
import type { Mode } from "@/lib/automations/engine";
import type { AutomationSummary } from "@/lib/automations/queries";
import { cn } from "@/lib/utils";
import { hint, Section } from "./section";

const MODES: { key: Mode; label: string }[] = [
  { key: "off", label: "Off" },
  { key: "test", label: "Test" },
  { key: "on", label: "On" },
];

/** "3 in it now, 12 finished in the last 30 days." */
export function runCounts(a: Pick<AutomationSummary, "active" | "finished" | "stopped" | "failed" | "mode">): string {
  const parts = [
    a.active ? `${a.active} in it now${a.mode === "test" ? " (testing)" : ""}` : "",
    a.finished ? `${a.finished} finished` : "",
    a.stopped ? `${a.stopped} stopped early` : "",
    a.failed ? `${a.failed} failed` : "",
  ].filter(Boolean);
  if (!parts.length) return "Nobody has been through it yet.";
  const [first, ...rest] = parts;
  const text = rest.length ? `${[first, ...rest.slice(0, -1)].join(", ")} and ${rest.at(-1)}` : first;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${a.finished || a.stopped || a.failed ? " in the last 30 days" : ""}.`;
}

/**
 * Off, Test or On for one automation. On sends to real leads, so it asks first, in place.
 * Test runs beside HighLevel and records what it would send, sending nothing.
 */
export function ModeSwitch({ automationKey, name, mode, canEdit }: { automationKey: string; name: string; mode: Mode; canEdit: boolean }) {
  const [asking, setAsking] = useState(false);
  const { pending, run } = useLeadAction();
  const change = (m: Mode) => {
    if (m === mode) return;
    if (m === "on" && !asking) return setAsking(true);
    setAsking(false);
    run(() => setAutomationMode({ key: automationKey, mode: m }), {
      onOk: (r) =>
        toast.success(m === "on" ? `${name} is on` : m === "test" ? `${name} is testing` : `${name} is off`, {
          description: r.canceled ? `${r.canceled} ${r.canceled === 1 ? "run" : "runs"} in progress ended.` : undefined,
        }),
    });
  };
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <fieldset disabled={!canEdit || pending} className="inline-flex rounded-full border bg-card p-0.5">
        <legend className="sr-only">{name}: Off, Test or On</legend>
        {MODES.map((m) => (
          <label
            key={m.key}
            className={cn(
              "relative inline-flex min-h-8 cursor-pointer items-center rounded-full px-3.5 text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring",
              mode === m.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              (!canEdit || pending) && "cursor-not-allowed",
            )}
          >
            <input type="radio" name={`mode-${automationKey}`} value={m.key} checked={mode === m.key} onChange={() => change(m.key)} className="sr-only" />
            {m.label}
          </label>
        ))}
      </fieldset>
      {asking && (
        <div role="group" aria-label={`Switch ${name} on`} className="flex max-w-xs flex-col gap-2 rounded-xl border bg-card p-3 text-sm sm:items-end sm:text-right">
          <p>This sends real emails and texts to leads from now on (when sending is switched on). Switch it on?</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={pending} onClick={() => change("on")}>
              Switch on
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Settings → Automations: each automation in one line, its switch, and how many are in it. */
export function AutomationsSection({ automations, canEdit, sendingOff }: { automations: AutomationSummary[]; canEdit: boolean; sendingOff: boolean }) {
  return (
    <Section
      id="automations"
      title="Automations"
      intro={
        <>
          What HighLevel&apos;s workflows did, now in Spiral OS: welcome emails, appointment reminders and follow-ups. Each starts Off. Test shows what it would send,
          sending nothing; switch it On once Marcel has approved the wording.{canEdit ? "" : " Only Marcel or OpsLabs can switch them."}
        </>
      }
    >
      {sendingOff && (
        <p className={cn(hint, "text-sm")}>
          Sending is switched off above, so anything an automation sends is kept in the lead’s conversation, marked “Not sent”.
        </p>
      )}
      <ul className="divide-y rounded-2xl border bg-card">
        {automations.map((a) => (
          <li key={a.key} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
            <div className="min-w-0 flex-1">
              <h3 className="font-bold">{a.name}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">{describeTrigger(a.definition)}.</p>
              <p className="mt-1.5 text-sm">{runCounts(a)}</p>
              <Link
                href={`/settings/automations/${a.key}`}
                className="mt-1.5 inline-flex min-h-6 items-center gap-1 text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                See the steps and runs
                <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            </div>
            <ModeSwitch automationKey={a.key} name={a.name} mode={a.mode} canEdit={canEdit} />
          </li>
        ))}
      </ul>
    </Section>
  );
}
