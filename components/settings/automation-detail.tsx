"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { CircleCheck, CircleSlash, Clock, GitBranch, Mail, MessageSquareText, OctagonAlert, Pencil, Square, TriangleAlert } from "lucide-react";
import { StopRun } from "@/components/leads/record/automations-panel";
import { describeExits, describeStep, describeTrigger, type DescribedStep } from "@/lib/automations/describe";
import { describeBlanks, type Part, type StepPreview } from "@/lib/automations/preview";
import type { AutomationSummary, RunView } from "@/lib/automations/queries";
import { cn } from "@/lib/utils";
import { ModeSwitch, runCounts } from "./automations-section";

type LabeledRun = Omit<RunView, "log"> & {
  startedLabel: string;
  finishedLabel: string | null;
  nextLabel: string | null;
  log: (RunView["log"][number] & { label: string })[];
};

const STEP_ICON: Record<DescribedStep["kind"], typeof Mail> = { send: Mail, wait: Clock, if: GitBranch, change: Pencil, end: Square };

function Steps({ steps, previews, mailFrom, depth = 0 }: { steps: DescribedStep[]; previews: Record<string, StepPreview>; mailFrom: string; depth?: number }) {
  return (
    <ol className={cn("flex flex-col gap-2", depth > 0 && "mt-2 border-l-2 pl-4")}>
      {steps.map((s) => {
        const Icon = s.kind === "send" && s.text.startsWith("Text") ? MessageSquareText : STEP_ICON[s.kind];
        const preview = previews[s.id];
        return (
          <li key={s.id} className="text-sm">
            <p className="flex items-start gap-2">
              <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span className={cn("min-w-0 break-words", s.kind === "send" && "font-semibold")}>{s.text}</span>
            </p>
            {preview && <Read preview={preview} mailFrom={mailFrom} />}
            {s.then && (
              <div className="mt-1 pl-6">
                <p className="text-xs font-semibold text-muted-foreground">Yes</p>
                <Steps steps={s.then} previews={previews} mailFrom={mailFrom} depth={depth + 1} />
              </div>
            )}
            {s.else && (
              <div className="mt-2 pl-6">
                <p className="text-xs font-semibold text-muted-foreground">Otherwise</p>
                <Steps steps={s.else} previews={previews} mailFrom={mailFrom} depth={depth + 1} />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Words with their blanks drawn as dashed boxes. */
function Words({ parts }: { parts: Part[] }) {
  return parts.map((p, i) =>
    typeof p === "string" ? (
      p
    ) : (
      <span key={i} className="rounded border border-dashed border-muted-foreground bg-muted px-1 font-semibold">
        {p.field}
      </span>
    ),
  );
}

/** "Read the email": the whole thing as the lead gets it, opened only when asked. */
function Read({ preview: p, mailFrom }: { preview: StepPreview; mailFrom: string }) {
  const [open, setOpen] = useState(false);
  const what = p.kind === "email" ? "email" : p.kind === "text" ? "text" : "alert";
  return (
    <details className="mt-1 pl-6" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="inline-flex min-h-6 cursor-pointer list-none items-center text-xs font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        {open ? `Hide the ${what}` : `Read the ${what}`}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        {p.kind === "email" ? (
          <>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
              <dt className="text-muted-foreground">From</dt>
              <dd className="break-words">Spiral NY &lt;{mailFrom}&gt;</dd>
              <dt className="text-muted-foreground">Subject</dt>
              <dd className="break-words font-semibold">
                <Words parts={p.subject} />
              </dd>
            </dl>
            {open && <EmailPreview html={p.html} />}
          </>
        ) : (
          <p className="whitespace-pre-wrap break-words rounded-xl border bg-muted/50 p-3 text-sm">
            <Words parts={p.body} />
          </p>
        )}
        {p.blanks.length > 0 && <p className="text-xs text-muted-foreground">Filled in for each lead: {describeBlanks(p.blanks)}.</p>}
        {p.kind === "alert" && <p className="text-xs text-muted-foreground">A text to the team member the lead is assigned to (or everyone with alerts on), never to the lead.</p>}
      </div>
    </details>
  );
}

/**
 * The email in a sandboxed frame: no script can run in it; its links open in a new tab, so the
 * buttons can be checked. Emails are designed for white, so it stays white in dark mode.
 */
function EmailPreview({ html }: { html: string }) {
  const [height, setHeight] = useState(480);
  const frame = useRef<HTMLIFrameElement>(null);
  const csp = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
  const doc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">`);
  return (
    <iframe
      ref={frame}
      title="The email as a lead gets it"
      // No allow-scripts: nothing in it can run. allow-same-origin only lets this page measure its height.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={doc}
      onLoad={() => {
        const h = frame.current?.contentDocument?.documentElement.scrollHeight;
        if (h) setHeight(Math.min(h + 2, 1600));
      }}
      style={{ height }}
      className="w-full rounded-lg border bg-white"
    />
  );
}

const STATUS: Record<RunView["status"], { label: string; Icon: typeof Clock; tone: string }> = {
  active: { label: "In progress", Icon: Clock, tone: "" },
  done: { label: "Finished", Icon: CircleCheck, tone: "" },
  exited: { label: "Stopped", Icon: CircleSlash, tone: "text-muted-foreground" },
  canceled: { label: "Stopped", Icon: CircleSlash, tone: "text-muted-foreground" },
  failed: { label: "Failed", Icon: OctagonAlert, tone: "text-bad" },
};

/** One automation's page: what starts it, its steps, what stops it, and recent runs with their log. */
export function AutomationDetail({
  automation: a,
  canEdit,
  runs,
  previews,
  mailFrom,
}: {
  automation: AutomationSummary;
  canEdit: boolean;
  runs: LabeledRun[];
  previews: Record<string, StepPreview>;
  mailFrom: string;
}) {
  const exits = describeExits(a.definition);
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="brand-underline text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">{a.name}</h1>
          <p className="mt-3 max-w-2xl text-muted-foreground">{a.description}</p>
          <p className="mt-2 text-sm">{runCounts(a)}</p>
        </div>
        <ModeSwitch automationKey={a.key} name={a.name} mode={a.mode} canEdit={canEdit} />
      </header>
      {a.mode === "off" && (
        <p className="flex items-start gap-2 rounded-xl border px-4 py-3 text-sm">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          It&apos;s off: nothing starts it. Test runs it for real leads without sending anything, so you can see here what it would do.
        </p>
      )}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section aria-labelledby="what-it-does" className="flex flex-col gap-4">
          <h2 id="what-it-does" className="text-lg font-bold">
            What it does
          </h2>
          <div className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5">
            <p className="text-sm font-semibold">{describeTrigger(a.definition)}:</p>
            <Steps steps={a.definition.steps.map(describeStep)} previews={previews} mailFrom={mailFrom} />
            {a.definition.oncePerPerson && <p className="text-sm text-muted-foreground">Once per person, ever.</p>}
            {exits.length > 0 && (
              <div className="border-t pt-3 text-sm">
                <p className="font-semibold">It stops early if</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                  {exits.map((x) => (
                    <li key={x}>{x.charAt(0).toLowerCase() + x.slice(1)}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Version {a.version}. Emails go out from info@ with Spiral NY&apos;s footer; texts wait for the morning outside 9 AM to 8 PM their time.</p>
          </div>
        </section>

        <section aria-labelledby="recent-runs" className="flex flex-col gap-4">
          <h2 id="recent-runs" className="text-lg font-bold">
            Who has been through it
          </h2>
          {runs.length === 0 ? (
            <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {runs.map((r) => (
                <RunItem key={r.id} r={r} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function RunItem({ r }: { r: LabeledRun }) {
  const s = STATUS[r.status];
  return (
    <li className="rounded-xl border bg-card p-3 text-sm">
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
}
