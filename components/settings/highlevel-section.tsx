"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, CircleCheck, Download, LoaderCircle, Pause, RefreshCw, Square } from "lucide-react";
import { toast } from "sonner";
import { resumeHighLevelRun, startHighLevelRun, stopHighLevelRun } from "@/app/(os)/settings/highlevel-actions";
import { isBusy, useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { AGENT_TAGS, KEY_TAGS, REASONS, REASON_KEYS, type Reason } from "@/lib/highlevel/rules";
import type { HighLevelStatus, RunView } from "@/lib/highlevel/status";
import type { Counts, Phase } from "@/lib/highlevel/types";
import { stageLabel, type Stage } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { hint, Panel, PANELS, Section } from "./section";

const n = (v: number | undefined) => (v ?? 0).toLocaleString("en-US");
const plural = (v: number | undefined, one: string, many = `${one}s`) => `${n(v)} ${(v ?? 0) === 1 ? one : many}`;

const PHASE_LABELS: Record<Phase, string> = {
  reference: "Reading HighLevel's setup",
  contacts: "Reading every contact",
  signals: "Reading what happened with each one",
  reasons: "Working out who comes across",
  people: "Bringing people over",
  messages: "Copying texts and calls",
  records: "Copying appointments and form answers",
  files: "Copying files",
  finish: "Finishing",
};
const SIGNAL_LABELS: Record<string, string> = {
  start: "Getting ready",
  forms: "Form answers",
  opps: "The pipeline",
  events: "Appointments",
  texts: "Texts and calls",
  mail: "New emails",
};
/** What the progress numbers count, per phase (none where the count isn't meaningful to a person). */
const UNITS: Partial<Record<Phase, string>> = { contacts: "contacts", reasons: "contacts checked", people: "people", messages: "messages read", files: "files" };
const LANDING_ORDER: Stage[] = ["signed", "getting_license", "thinking", "contacted", "new", "not_interested"];

/**
 * Moving off HighLevel: check who would come across, bring them over with their history, then
 * keep up with changes until HighLevel is cancelled. Shows the run going on now (refreshing every
 * few seconds), what the last preview found, and what the import brought.
 */
export function HighLevelSection({ status, canEdit, labels }: { status: HighLevelStatus; canEdit: boolean; labels: { at: Record<string, string>; day: Record<string, string> } }) {
  const router = useRouter();
  const running = status.current?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      if (!isBusy() && document.visibilityState === "visible") router.refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [running, router]);

  const at = (iso: string | null) => (iso ? (labels.at[iso] ?? iso) : "");
  const day = (iso: string | null) => (iso ? (labels.day[iso] ?? iso) : "");
  const imported = status.lastImport;
  const preview = status.lastPreview && (!imported || status.lastPreview.startedAt > imported.startedAt) ? status.lastPreview : null;

  return (
    <Section
      id="highlevel"
      title="Bringing leads over"
      intro={<>Spiral NY&apos;s leads and agents, copied out of HighLevel with their history. Nothing in HighLevel changes.{canEdit ? "" : " Only Marcel or OpsLabs can start it."}</>}
      info="Spiral OS copies leads and agents out of HighLevel with their texts, emails, calls, notes, appointments and form answers, so HighLevel can be cancelled. It only ever reads."
    >
      {!status.configured ? (
        <Card>
          <p className="text-sm">
            <span className="font-semibold">HighLevel access isn&apos;t set up on this server.</span>{" "}
            <span className="text-muted-foreground">OpsLabs adds it (a read-only Private Integration token for the SPiRALNY sub-account).</span>
          </p>
        </Card>
      ) : status.current ? (
        <CurrentRun run={status.current} canEdit={canEdit} at={at} />
      ) : (
        <>
          {status.failed && <Failed run={status.failed} at={at} />}
          {imported ? (
            <Imported status={status} run={imported} canEdit={canEdit} at={at} day={day} />
          ) : preview ? (
            <Preview run={preview} canEdit={canEdit} at={at} />
          ) : (
            <Start canEdit={canEdit} />
          )}
          {imported && preview && <Preview run={preview} canEdit={canEdit} at={at} again />}
        </>
      )}
      {/* Once people are over, "How it decides" sits beside them (in Imported). */}
      {(!imported || status.current || !status.configured) && <Rules />}
    </Section>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5", className)}>{children}</div>;
}

function useStart() {
  const { pending, run } = useLeadAction();
  const start = (kind: "preview" | "import" | "changes", full = false) =>
    run(() => startHighLevelRun({ kind, full }), {
      onOk: () =>
        toast.success(
          kind === "preview"
            ? "Reading HighLevel. This takes about 10 minutes."
            : kind === "import"
              ? full
                ? "Reading everything again. You can leave this page."
                : "Bringing people over. You can leave this page."
              : "Checking HighLevel for changes",
        ),
    });
  return { pending, start };
}

function Start({ canEdit }: { canEdit: boolean }) {
  const { pending, start } = useStart();
  return (
    <Card>
      <div className="flex flex-col gap-1">
        <p className="font-bold">First, see who would come across</p>
        <p className="text-sm text-muted-foreground">
          Spiral OS reads every HighLevel contact and what happened with each, then shows how many people it would bring over and where they&apos;d land. Nothing
          appears in Leads yet. HighLevel&apos;s opt-outs are added to Spiral OS&apos;s opt-out list right away.
        </p>
      </div>
      {canEdit && (
        <Button className="self-start" disabled={pending} onClick={() => start("preview")}>
          See who would come across
        </Button>
      )}
    </Card>
  );
}

function CurrentRun({ run, canEdit, at }: { run: RunView; canEdit: boolean; at: (iso: string | null) => string }) {
  const { pending, run: act } = useLeadAction();
  const stalled = run.stalled;
  const what = run.kind === "preview" ? "Checking who would come across" : run.kind === "import" ? "Bringing people over from HighLevel" : "Checking HighLevel for changes";
  const phase = run.phase ? PHASE_LABELS[run.phase] : "";
  const detail = (run.phase === "signals" || run.phase === "records") && run.detail ? SIGNAL_LABELS[run.detail] : null;
  const unit = run.phase ? UNITS[run.phase] : undefined;
  const pct = run.progress ? Math.round((run.progress.done / run.progress.total) * 100) : null;
  const so = soFar(run.counts);
  return (
    <Card>
      <div className="flex items-start gap-3">
        {run.status === "paused" || stalled ? (
          <Pause aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        ) : (
          <LoaderCircle aria-hidden className="mt-0.5 size-5 shrink-0 animate-spin text-brand motion-reduce:animate-none" />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-bold">{what}</p>
          <p role="status" className="mt-0.5 text-sm text-muted-foreground">
            {run.status === "paused"
              ? `Paused: ${run.error ?? "waiting."}${run.resumeAfter ? ` It carries on at ${at(run.resumeAfter)}.` : ""}`
              : stalled
                ? "Paused: the server restarted in the middle. Carry on from where it got to."
                : `${phase}${detail ? `: ${detail.toLowerCase()}` : ""}. Step ${run.step} of ${run.steps}.`}
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <div
          role="progressbar"
          aria-label={phase || what}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          aria-valuetext={run.progress && unit ? `${n(run.progress.done)} of ${n(run.progress.total)} ${unit}` : undefined}
          className="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div
            className={cn("h-full rounded-full bg-primary transition-[width] duration-500", pct === null && "w-1/3 animate-pulse motion-reduce:animate-none")}
            style={pct === null ? undefined : { width: `${Math.max(pct, 2)}%` }}
          />
        </div>
        {run.progress && unit && (
          <p className="tabular text-xs text-muted-foreground">
            {n(run.progress.done)} of {n(run.progress.total)} {unit}
          </p>
        )}
      </div>
      {so && <p className="text-sm">{so}</p>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          {(stalled || run.resumeDue) && (
            <Button disabled={pending} onClick={() => act(() => resumeHighLevelRun(), { onOk: () => toast.success("Carrying on") })}>
              <ArrowRight aria-hidden />
              Carry on
            </Button>
          )}
          <Button variant="outline" disabled={pending} onClick={() => act(() => stopHighLevelRun(), { onOk: () => toast("Stopped. What was already copied stays.") })}>
            <Square aria-hidden />
            Stop
          </Button>
        </div>
      )}
      <p className={hint}>Started at {at(run.startedAt)}. You can leave this page; it keeps going.</p>
    </Card>
  );
}

/** "So far 312 new people, 4,120 emails and 37 notes." */
function soFar(c: Counts): string | null {
  const parts = [
    c.peopleNew ? plural(c.peopleNew, "new person", "new people") : null,
    c.peopleMatched ? plural(c.peopleMatched, "person already in Leads", "people already in Leads") : null,
    c.emails ? plural(c.emails, "email") : null,
    c.texts ? plural(c.texts, "text") : null,
    c.calls ? plural(c.calls, "call") : null,
    c.notes ? plural(c.notes, "note") : null,
    c.appointments ? plural(c.appointments, "appointment") : null,
    c.submissions ? plural(c.submissions, "form answer") : null,
    c.files ? plural(c.files, "file") : null,
  ].filter(Boolean) as string[];
  const failed = c.failed ? ` ${plural(c.failed, "contact")} couldn't be saved and ${c.failed === 1 ? "was" : "were"} left in HighLevel.` : "";
  if (!parts.length) return c.contacts ? `${plural(c.contacts, "contact")} read so far.${failed}` : failed.trim() || null;
  return `So far ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}.${failed}`;
}

const list = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? ""));

function Rows({ rows, label }: { rows: { label: React.ReactNode; value: number; note?: string }[]; label: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{label}</h3>
      <dl className="mt-2 divide-y rounded-xl border">
        {rows.map((r, i) => (
          <div key={i} className="flex items-baseline justify-between gap-4 px-3 py-2 text-sm">
            <dt className="min-w-0">
              {r.label}
              {r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}
            </dt>
            <dd className="tabular shrink-0 font-semibold">{n(r.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Preview({ run, canEdit, at, again = false }: { run: RunView; canEdit: boolean; at: (iso: string | null) => string; again?: boolean }) {
  const { pending, start } = useStart();
  const c = run.counts;
  const reasons = REASON_KEYS.filter((k) => c.reasons?.[k]).sort((a, b) => (c.reasons![b] ?? 0) - (c.reasons![a] ?? 0));
  const stages = LANDING_ORDER.filter((s) => c.stages?.[s]);
  const staying = Math.max(0, (c.contacts ?? 0) - (c.selected ?? 0));
  return (
    <Card>
      <div>
        <p className="text-3xl font-bold tracking-tight">{plural(c.selected, "person", "people")}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {again ? "would come across now" : "would come across"}, of {plural(c.contacts, "HighLevel contact")}. The other {n(staying)} stay in the archive (mostly the
          prospect lists), which you can download any time.
        </p>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Rows
          label="Why they come across"
          rows={reasons.map((k) => ({ label: REASONS[k as Reason], value: c.reasons![k] ?? 0 }))}
        />
        <Rows
          label="Where they'd land in Leads"
          rows={[
            ...stages.map((s) => ({
              label: stageLabel(s),
              value: c.stages![s] ?? 0,
              note: s === "not_interested" ? "Nothing happened in six months, opted out, or marked lost" : s === "signed" ? "Spiral NY agents" : undefined,
            })),
            ...(c.alreadyInLeads ? [{ label: "Already in Leads", value: c.alreadyInLeads, note: "Their records gain HighLevel's history; their stage stays" }] : []),
          ]}
        />
      </div>
      <p className={hint}>A person can have more than one reason, so the reasons add up to more than the total.</p>
      <ul className="flex flex-col gap-1.5 text-sm">
        {(c.optOutsAdded ?? 0) > 0 && (
          <li>
            <span className="font-semibold">{plural(c.optOutsAdded, "opt-out")}</span> from HighLevel (for email, texts and calls) are on Spiral OS&apos;s opt-out list
            now. Nothing will be sent there.
          </li>
        )}
        {(c.activeOnly ?? 0) > 0 && (
          <li>
            <span className="font-semibold">{plural(c.activeOnly, "more contact")}</span> were active in HighLevel this past year only through automated or incoming
            email (newsletters, vendors, notices). They stay in the archive.
          </li>
        )}
        {(c.ownAddresses ?? 0) > 0 && (
          <li>
            <span className="font-semibold">{plural(c.ownAddresses, "contact")}</span> {c.ownAddresses === 1 ? "is" : "are"} Spiral NY&apos;s own (the team, info@,
            support@), not leads.
          </li>
        )}
        {(c.noReach ?? 0) > 0 && (
          <li>
            <span className="font-semibold">{plural(c.noReach, "contact")}</span> with no email or phone number (Instagram conversations) stay in HighLevel&apos;s
            archive. Their messages stay in the Instagram app.
          </li>
        )}
        <li>Passwords from HighLevel&apos;s &ldquo;Create your Password&rdquo; field are never copied.</li>
      </ul>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          {!again && (
            <Button disabled={pending} onClick={() => start("import")}>
              Bring them over
            </Button>
          )}
          <Button variant="outline" disabled={pending} onClick={() => start("preview")}>
            <RefreshCw aria-hidden />
            Check again
          </Button>
        </div>
      )}
      <p className={hint}>Checked at {at(run.finishedAt)}. Bringing them over within six hours reuses this check.</p>
    </Card>
  );
}

function Imported({ status, run, canEdit, at, day }: { status: HighLevelStatus; run: RunView; canEdit: boolean; at: (iso: string | null) => string; day: (iso: string | null) => string }) {
  const { pending, start } = useStart();
  const c = run.counts;
  const t = status.changesTotals;
  const b = status.brought;
  const f = status.files;
  const reread = status.firstImportAt && run.finishedAt && run.finishedAt !== status.firstImportAt;
  const came = [
    { label: "New leads and agents", value: b.people - b.matched },
    { label: "Already in Leads", value: b.matched },
    { label: "Emails", value: b.emails },
    { label: "Texts", value: b.texts },
    { label: "Calls", value: b.calls },
    { label: "Notes", value: b.notes },
    { label: "Appointments", value: b.appointments },
    { label: "Form answers", value: b.submissions },
    { label: "Files", value: f.copied },
  ].filter((r) => r.value);
  const since = [
    { label: "New people", value: t.peopleNew },
    { label: "Emails", value: t.emails },
    { label: "Texts", value: t.texts },
    { label: "Calls", value: t.calls },
    { label: "Notes", value: t.notes },
    { label: "Appointments", value: t.appointments },
    { label: "Form answers", value: t.submissions },
  ].filter((r): r is { label: string; value: number } => Boolean(r.value));
  const left = list(
    [
      c.skipped?.ringless_voicemail ? plural(c.skipped.ringless_voicemail, "ringless voicemail drop") : "",
      (c.skipped?.instagram ?? 0) + (c.skipped?.facebook ?? 0) ? `${n((c.skipped?.instagram ?? 0) + (c.skipped?.facebook ?? 0))} Instagram and Facebook messages` : "",
      c.skipped?.activity ? plural(c.skipped.activity, "HighLevel activity line") : "",
    ].filter(Boolean),
  );
  return (
    <div className={PANELS}>
      <Panel
        id="hl-brought"
        title={
          <span className="flex items-center gap-2">
            <CircleCheck aria-hidden className="size-4.5 shrink-0 text-good" />
            {plural(b.people, "person", "people")} brought over on {day(status.firstImportAt ?? run.finishedAt)}
          </span>
        }
        description={reread ? `Everything was last read again on ${day(run.finishedAt)}.` : "With their history, all marked read."}
      >
        <Figures rows={came} label="What came across" />
        {(left || f.waiting > 0 || f.failed > 0 || (c.failed ?? 0) > 0) && (
          <div className="flex flex-col gap-1.5 px-5 py-4 text-sm">
            {left && <p className="text-muted-foreground">Left in HighLevel: {left}. Instagram and Facebook conversations stay in those apps.</p>}
            {f.waiting > 0 && (
              <p className="text-muted-foreground">
                {plural(f.waiting, "file")} {status.storageReady ? "still being copied" : "waiting for file storage on this server"} (Welcome-form photos, call
                recordings, texted pictures).
              </p>
            )}
            {(c.failed ?? 0) > 0 && (
              <p className="flex items-start gap-1.5 text-bad">
                <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
                {plural(c.failed!, "contact")} couldn&apos;t be saved and {c.failed === 1 ? "was" : "were"} left in HighLevel; reading everything again tries
                {c.failed === 1 ? " it" : " them"} once more.
              </p>
            )}
            {f.failed > 0 && (
              <p className="flex items-start gap-1.5 text-bad">
                <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
                {plural(f.failed, "file")} couldn&apos;t be copied (HighLevel didn&apos;t hand {f.failed === 1 ? "it" : "them"} over after three tries).
              </p>
            )}
          </div>
        )}
        {canEdit && (
          <div className="flex flex-col gap-3 px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={pending} variant="outline" onClick={() => start("import", true)}>
                Read everything again
              </Button>
              <Button asChild variant="outline">
                <a href="/api/leads/highlevel-archive" download>
                  <Download aria-hidden />
                  Download the archive
                </a>
              </Button>
            </div>
            <p className={hint}>
              Reading everything again (about 45 minutes) adds only what&apos;s missing and refreshes what changed; do it once more just before HighLevel is
              cancelled. The archive is every HighLevel contact ({n(status.imported.archive)}) as a spreadsheet, with their tags, opt-outs and fields.
            </p>
          </div>
        )}
      </Panel>
      <div className="flex min-w-0 flex-col gap-6">
        <Panel
          id="hl-keeping-up"
          title="Keeping up until HighLevel is cancelled"
          description={
            status.lastChanges
              ? `Checked every 10 minutes; last at ${at(status.lastChanges.finishedAt)}.`
              : "Checked every 10 minutes; the first check runs within 10 minutes of the import."
          }
          actions={
            canEdit && (
              <Button size="sm" disabled={pending} variant="outline" onClick={() => start("changes")}>
                <RefreshCw aria-hidden />
                Check now
              </Button>
            )
          }
        >
          {since.length > 0 ? (
            <Figures rows={since} label="Since the import" />
          ) : (
            <p className="px-5 py-4 text-sm text-muted-foreground">{status.changeChecks ? "Nothing new since the import." : "No checks yet."}</p>
          )}
        </Panel>
        <Rules />
      </div>
    </div>
  );
}

/** Counts as quiet label/number pairs, two to a line where there's room. */
function Figures({ rows, label }: { rows: { label: string; value: number }[]; label: string }) {
  return (
    <dl aria-label={label} className="grid gap-x-10 px-5 py-3 sm:grid-cols-2">
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="tabular font-semibold">{n(r.value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Failed({ run, at }: { run: RunView; at: (iso: string | null) => string }) {
  if (run.error === "Stopped.") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        The last run was stopped at {at(run.finishedAt)}. What it had copied stays.
      </p>
    );
  }
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl border border-bad/40 bg-card px-4 py-3 text-sm">
      <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-bad" />
      <span>
        <span className="font-semibold">The last run stopped at {at(run.finishedAt)}.</span> {run.error} What it had copied stays; starting again carries on.
      </span>
    </p>
  );
}

/** The rules in plain words, behind a disclosure. */
function Rules() {
  return (
    <details className="group rounded-2xl border bg-card">
      <summary className="flex min-h-13 cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-5 font-bold focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        How it decides
        <ArrowRight aria-hidden className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      </summary>
      <div className="flex flex-col gap-4 border-t px-5 py-4 text-sm">
        <div>
          <h3 className="font-semibold">Who comes across</h3>
          <p className="mt-1 text-muted-foreground">Anyone with an email address or phone number who:</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            {REASON_KEYS.map((k) => (
              <li key={k}>
                {REASONS[k]}
                {k === "tag" && <span className="text-muted-foreground"> ({KEY_TAGS.join(", ")})</span>}
                {k === "reached_out" && <span className="text-muted-foreground"> (a STOP reply alone doesn&apos;t count)</span>}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-muted-foreground">
            Everyone else stays in the archive: the Indeed and student lists, anyone who only got email blasts, and anyone whose only activity is email to info@
            (vendors, notices, spam).
          </p>
        </div>
        <div>
          <h3 className="font-semibold">Where they land</h3>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            <li>
              Agents (tagged {AGENT_TAGS.slice(0, 3).map((t) => `“${t}”`).join(", ")} and the like, or who filled a Welcome form) go to Signed.
            </li>
            <li>Anyone who opted out of email and texts, was marked lost, or had nothing happen in six months goes to Not interested.</li>
            <li>Anyone who met with the team goes to Thinking it over; anyone the team was in touch with, or with a meeting booked, to Contacted; anyone else to New.</li>
            <li>People already in Leads keep their stage, except that becoming an agent moves them to Signed. Fields the team changed by hand are never overwritten.</li>
          </ul>
        </div>
        <div>
          <h3 className="font-semibold">What comes with them</h3>
          <p className="mt-1 text-muted-foreground">
            Their details, tags, fields (bio, license number, social links), notes, emails, texts, calls, appointments, form answers and the photos they uploaded. It all
            arrives read, so nothing old shows as needing a reply. Automated emails keep their words but not their design.
          </p>
        </div>
        <div>
          <h3 className="font-semibold">What stays behind</h3>
          <p className="mt-1 text-muted-foreground">
            Ringless voicemail drops, Instagram and Facebook messages, HighLevel&apos;s workflows (rebuilt in Spiral OS separately), and passwords, which are never copied.
          </p>
        </div>
      </div>
    </details>
  );
}
