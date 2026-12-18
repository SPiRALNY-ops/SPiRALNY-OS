"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, Laptop, Loader2, MousePointerClick } from "lucide-react";
import { toast } from "sonner";
import { archiveAction, discardDraftAction, publishAction, saveDraftAction } from "@/app/(os)/settings/automation-actions";
import { TipLabel } from "@/components/analytics/info-tip";
import { ModeSwitch, runCounts } from "@/components/settings/automations-section";
import { Panel as SettingsPanel } from "@/components/settings/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { panelId, tabId, UnderlineTabs } from "@/components/ui/underline-tabs";
import { actionFailed } from "@/components/leads/use-lead-action";
import { LeaveDialog, useUnsavedChanges } from "@/components/shell/unsaved-changes";
import { fileKeyFor, labelFromFilename, type AutomationFile } from "@/lib/automations/attachments";
import type { Draft } from "@/lib/automations/builder";
import { attachedFiles, EXITS, FILE_LIMITS, type Definition, type Exit, type Step } from "@/lib/automations/definition";
import { describeStep, describeTrigger } from "@/lib/automations/describe";
import { StepWords } from "./step-words";
import type { AutomationSummary } from "@/lib/automations/queries";
import { allIds, findStep, insertStep, moveStep, newStep, positionOf, removeStep, replaceStep, type ListRef } from "@/lib/automations/tree";
import { definitionProblems } from "@/lib/automations/validate";
import { cn } from "@/lib/utils";
import { TagInput, TriggerEditor } from "./conditions";
import { isMeetingEvent } from "./config";
import { FilesPanel, uploadFile, type Uploaded } from "./files";
import { checkLabel, Flow, type Selection } from "./flow";
import { FolderPicker } from "./folder-picker";
import { RunList, StepLog, type LabeledRun } from "./history";
import type { RunTotals } from "@/lib/automations/run-filters";
import { StepPanel } from "./step-panel";
import { TryIt } from "./try-it";

type Doc = { name: string; description: string; folder: string | null; definition: Definition };
const same = (a: Doc | null, b: Doc | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * One automation, to read, change and try. Changes are a draft until someone publishes them (runs
 * keep following what's published); anyone on the team can draft, Marcel and OpsLabs publish.
 * The steps are edited on a larger screen; on a phone they're an outline, and everything else works.
 */
export function AutomationWorkspace({
  summary,
  published,
  draft,
  runs,
  runTotals,
  files,
  canPublish,
  canSwitch,
  tags,
  folders,
  timeZone,
  companyAddress,
  savedLabel,
}: {
  summary: AutomationSummary;
  published: Definition | null;
  draft: Draft | null;
  /** The newest runs (everyone), and how many there are in each group. */
  runs: LabeledRun[];
  runTotals: RunTotals;
  /** The PDFs uploaded for its emails (Details, Files). */
  files: AutomationFile[];
  canPublish: boolean;
  canSwitch: boolean;
  tags: string[];
  folders: string[];
  timeZone: string;
  companyAddress: string;
  savedLabel: string | null;
}) {
  const router = useRouter();
  // What's published, kept here so a publish on this page becomes the new "nothing to save" at once.
  const [live, setLive] = useState<Doc | null>(published ? { name: summary.name, description: summary.description, folder: summary.folder, definition: published } : null);
  const [saved, setSaved] = useState<Doc | null>(draft ? (draft as Doc) : null);
  const [doc, setDoc] = useState<Doc>((draft as Doc) ?? live!);
  const [selected, setSelected] = useState<Selection>(null);
  const [tab, setTab] = useState<TabKey>("builder");
  const [savedAt, setSavedAt] = useState(savedLabel);
  // The change bar and the tabs stay pinned at the top while the page scrolls; the step panel sits
  // just under them (their height, measured, is --pinned).
  const root = useRef<HTMLDivElement>(null);
  const pinned = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pinned.current;
    if (!el) return;
    const set = () => root.current?.style.setProperty("--pinned", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [busy, start] = useTransition();
  // Uploads are kept at once (not part of the draft): Marcel and OpsLabs upload, as they publish.
  const [uploaded, setUploaded] = useState<Uploaded>(() => new Map(files.map((f) => [f.key, f])));
  const onUploaded = (f: AutomationFile) => setUploaded((m) => new Map(m).set(f.key, f));
  const baseline = saved ?? live;
  const dirty = !same(doc, baseline);
  const hasDraft = Boolean(saved) || dirty;
  const d = doc.definition;

  const problems = useMemo(() => [...(doc.name.trim() ? [] : ["Give it a name (Settings)."]), ...definitionProblems(d)], [d, doc.name]);
  const byStep = useMemo(() => {
    const ids = allIds(d.steps ?? []);
    const m = new Map<string, string>();
    for (const p of problems) {
      const n = /^Step (\d+) \([^)]*\): (.*)$/.exec(p);
      if (n && ids[Number(n[1]) - 1] && !m.has(ids[Number(n[1]) - 1])) m.set(ids[Number(n[1]) - 1], n[2].charAt(0).toUpperCase() + n[2].slice(1));
    }
    return m;
  }, [problems, d.steps]);

  // Leaving with unsaved changes asks first (components/shell/unsaved-changes.tsx).
  const { leaving, leaveNow, stay } = useUnsavedChanges(dirty);

  const setDef = (next: Definition) => setDoc((x) => ({ ...x, definition: next }));
  const updateDef = (fn: (d: Definition) => Definition) => setDoc((x) => ({ ...x, definition: fn(x.definition) }));
  const setSteps = (steps: Step[]) => setDef({ ...d, steps });
  // Files an email carries that nobody has uploaded yet: Test and On wait for them.
  const notUploaded = useMemo(() => [...attachedFiles(d.steps ?? [])].filter((k) => !uploaded.has(k)).map((k) => d.files?.find((f) => f.key === k)?.label ?? k), [d, uploaded]);
  /** A new PDF chosen on an email step: uploaded first, then named in Files and attached to that email. */
  const uploadNew = async (stepId: string, file: File) => {
    const taken = (d.files ?? []).map((f) => f.key);
    if (taken.length >= FILE_LIMITS.perAutomation) return void toast.error(`An automation can have at most ${FILE_LIMITS.perAutomation} files.`);
    const label = labelFromFilename(file.name);
    const key = fileKeyFor(label, taken);
    const r = await uploadFile(summary.key, key, file);
    if (!r.ok) return void toast.error(r.error);
    onUploaded(r.file);
    updateDef((x) => {
      const st = findStep(x.steps, stepId);
      const steps = st?.type === "email" ? replaceStep(x.steps, stepId, { ...st, attachments: [...(st.attachments ?? []), key] }) : x.steps;
      return { ...x, files: [...(x.files ?? []), { key, label }], steps };
    });
    toast.success(`Attached “${label}”`, { description: "Change its name in Details, Files." });
  };
  const step = selected && selected !== "trigger" ? findStep(d.steps, selected) : null;
  const pos = step ? positionOf(d.steps, step.id) : null;

  const save = (then?: () => Promise<void>) =>
    start(async () => {
      try {
        await saveThen(then);
      } catch (error) {
        // The connection dropped or Spiral OS was updated: a toast, and every edit stays on screen.
        actionFailed(error);
      }
    });
  const saveThen = async (then?: () => Promise<void>) => {
    const r = await saveDraftAction({ key: summary.key, draft: doc });
    if (!r) return; // a redirect (signed out): the router is on its way
    if (!r.ok) return void toast.error(r.error);
    setSaved(doc);
    setSavedAt("just now");
    if (then) await then();
    else toast.success("Draft saved", { description: "It isn't live until it's published." });
    router.refresh();
  };
  const publish = () =>
    save(async () => {
      const r = await publishAction({ key: summary.key });
      if (!r) return;
      if (!r.ok) return void toast.error(r.error);
      setLive(doc);
      setSaved(null);
      toast.success(`Published: version ${r.version}`, { description: "Leads already in it finish on the version they started on." });
    });
  const discard = () =>
    start(async () => {
      try {
        const r = await discardDraftAction({ key: summary.key });
        if (!r) return;
        if (!r.ok) return void toast.error(r.error);
        setSaved(null);
        setDoc(live!);
        setSelected(null);
        toast("Draft discarded", { description: "Back to what's published." });
        router.refresh();
      } catch (error) {
        actionFailed(error);
      }
    });
  const goTo = (p: string) => {
    const n = /^Step (\d+) /.exec(p);
    if (n) {
      setSelected(allIds(d.steps)[Number(n[1]) - 1] ?? null);
      setTab("builder");
    } else if (/name|starts|Details/i.test(p)) setTab("settings");
  };

  return (
    <div ref={root} className="flex flex-col gap-5">
      <LeaveDialog
        leaving={leaving}
        busy={busy}
        description="Your changes to this automation aren't saved. Save them as a draft to keep them, or leave them behind."
        onSaveAndLeave={(go) => save(async () => leaveNow(go))}
        onDiscardAndLeave={(go) => {
          setDoc(baseline!); // nothing unsaved now, so nothing asks again
          leaveNow(go);
        }}
        onStay={stay}
      />
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {/* The "?" (what it's for) rides on the title's last word, so on a phone it stays beside the title. */}
          <h1 className="brand-underline title-rule text-2xl leading-tight font-bold tracking-tight break-words">
            <TipLabel label={doc.name || "Untitled automation"} info={doc.description || undefined} />
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            {doc.folder && <span className="rounded-full border px-2 py-0.5 text-xs font-semibold">{doc.folder}</span>}
            <span className="rounded-full border px-2 py-0.5 text-xs font-semibold">
              {summary.unpublished ? "Never published" : `Version ${summary.version}`}
              {summary.customized ? ", changed here" : summary.source === "library" ? ", from the library" : ""}
            </span>
            <span className="text-muted-foreground">{runCounts(summary) || "Nobody has been through it yet."}</span>
          </p>
          {notUploaded.length > 0 && (
            <p className="mt-2 flex items-start gap-1.5 text-sm font-semibold text-bad">
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>
                {notUploaded.length === 1 ? `“${notUploaded[0]}” isn't` : `${notUploaded.length} of its files aren't`} uploaded yet, so it can&apos;t go to Test or On.{" "}
                <button type="button" onClick={() => setTab("settings")} className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                  Files
                </button>
              </span>
            </p>
          )}
        </div>
        {summary.unpublished ? (
          <p className="max-w-56 text-sm text-muted-foreground sm:text-right">Off. Publish it first; then it can be switched to Test or On.</p>
        ) : (
          <ModeSwitch
            automationKey={summary.key}
            name={summary.name}
            mode={summary.mode}
            canEdit={canSwitch}
          />
        )}
      </header>

      {/* Pinned under the phone's top bar (the page itself scrolls). */}
      <div ref={pinned} className="sticky top-14 z-20 -mx-1 flex flex-col gap-3 bg-background px-1 pt-2 lg:top-0">
      {hasDraft && (
        <div className="flex flex-col gap-3 rounded-2xl border bg-card p-3 shadow-lg sm:flex-row sm:items-center sm:justify-between sm:p-4" role="region" aria-label="Changes">
          <div className="min-w-0 text-sm">
            <p className="font-semibold">{dirty ? "Changes not saved yet." : `Draft saved ${savedAt ?? ""}. It isn't live until it's published.`}</p>
            {problems.length > 0 ? (
              <p className="mt-0.5 flex flex-wrap items-start gap-1 text-bad">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span className="font-semibold">{problems.length === 1 ? "1 thing to fix before publishing:" : `${problems.length} things to fix before publishing. First:`}</span>
                <button type="button" onClick={() => goTo(problems[0])} className="text-left underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                  {problems[0]}
                </button>
              </p>
            ) : (
              !canPublish && <p className="mt-0.5 text-muted-foreground">Marcel or OpsLabs publishes it.</p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {dirty ? (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setDoc(baseline!)}>
                Undo changes
              </Button>
            ) : (
              saved &&
              live && (
                <Button variant="outline" size="sm" disabled={busy} onClick={discard}>
                  Discard draft
                </Button>
              )
            )}
            {(dirty || !canPublish) && (
              <Button variant={canPublish ? "outline" : "default"} size="sm" disabled={busy || !dirty} onClick={() => save()}>
                {busy && !canPublish && <Loader2 aria-hidden className="size-4 animate-spin" />}
                Save draft
              </Button>
            )}
            {canPublish && (
              <Button size="sm" disabled={busy || problems.length > 0} onClick={publish}>
                {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
                Publish
              </Button>
            )}
          </div>
        </div>
      )}

        <UnderlineTabs
          label="This automation"
          base={`automation-${summary.key}`}
          value={tab}
          onChange={setTab}
          tabs={[
            { key: "builder", label: "Builder" },
            { key: "settings", label: "Details" },
            { key: "try", label: "Try it on a lead" },
            { key: "people", label: "Who's been through it", count: runTotals.all || undefined },
            { key: "log", label: "Every step taken" },
          ]}
        />
      </div>

      <div className="flex flex-col gap-6">

        {tab === "builder" && (
          <Panel base={`automation-${summary.key}`} tab="builder">
          <div className="hidden gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] 2xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] 3xl:grid-cols-[minmax(0,1fr)_minmax(0,36rem)]">
            {/* The flow sits on a quiet canvas, so a short automation doesn't float in empty space. */}
            <div className="min-w-0 rounded-2xl border bg-muted/40 px-6 py-8">
              <Flow
                definition={d}
                selected={selected}
                onSelect={setSelected}
                problems={byStep}
                onInsert={(at: ListRef, index, type) => {
                  const s = newStep(d.steps, type);
                  setSteps(insertStep(d.steps, at, index, s));
                  setSelected(s.id);
                }}
              />
            </div>
            <aside
              aria-label="The chosen step"
              className="sticky top-[calc(var(--pinned,4rem)+1rem)] max-h-[calc(100svh-var(--pinned,4rem)-2rem)] self-start overflow-y-auto rounded-2xl border bg-card p-5"
            >
              {selected === "trigger" ? (
                <section aria-labelledby="trigger-title" className="flex flex-col gap-4">
                  <h2 id="trigger-title" className="text-lg font-bold">
                    What starts it
                  </h2>
                  <TriggerEditor definition={d} onChange={setDef} tags={tags} />
                </section>
              ) : step && pos ? (
                <StepPanel
                  key={step.id}
                  step={step}
                  check={checkLabel(d.steps, step.id) ?? undefined}
                  problem={byStep.get(step.id)}
                  canUp={pos.index > 0}
                  canDown={pos.index < pos.length - 1}
                  onChange={(next) => setSteps(replaceStep(d.steps, step.id, next))}
                  onMove={(by) => setSteps(moveStep(d.steps, step.id, by))}
                  onRemove={() => {
                    setSteps(removeStep(d.steps, step.id));
                    setSelected(null);
                  }}
                  ctx={{
                    tags,
                    meeting: isMeetingEvent(d.trigger.event),
                    formTrigger: d.trigger.event === "form.submitted",
                    companyAddress,
                    files: d.files ?? [],
                    uploaded,
                    canUpload: canPublish,
                    uploadNew: (file) => uploadNew(step.id, file),
                  }}
                />
              ) : (
                <Help />
              )}
            </aside>
          </div>
          <Outline definition={d} />
          </Panel>
        )}
        {tab === "settings" && (
          <Panel base={`automation-${summary.key}`} tab="settings">
            <SettingsTab
              doc={doc}
              setDoc={setDoc}
              files={
                <FilesPanel
                  automationKey={summary.key}
                  definition={d}
                  uploaded={uploaded}
                  canUpload={canPublish}
                  timeZone={timeZone}
                  onDefinition={updateDef}
                  onUploaded={onUploaded}
                />
              }
              tags={tags}
              folders={folders}
              summary={summary}
              canArchive={canPublish && summary.source === "custom"}
              // Through leaveNow: with unsaved changes the page's own copy in the history comes off first.
              onArchived={() => leaveNow(() => router.push("/settings/automations"))}
            />
          </Panel>
        )}
        {tab === "try" && (
          <Panel base={`automation-${summary.key}`} tab="try">
            <TryIt automationKey={summary.key} definition={d} timeZone={timeZone} />
          </Panel>
        )}
        {tab === "people" && (
          <Panel base={`automation-${summary.key}`} tab="people">
            <RunList automationKey={summary.key} initial={runs} totals={runTotals} goal={live?.definition.goal ?? null} />
          </Panel>
        )}
        {tab === "log" && (
          <Panel base={`automation-${summary.key}`} tab="log">
            <StepLog runs={runs} />
          </Panel>
        )}
      </div>
    </div>
  );
}

type TabKey = "builder" | "settings" | "try" | "people" | "log";

/** One tab's content (only the chosen one is on the page). */
function Panel({ base, tab, children }: { base: string; tab: TabKey; children: React.ReactNode }) {
  return (
    <div role="tabpanel" id={panelId(base, tab)} aria-labelledby={tabId(base, tab)}>
      {children}
    </div>
  );
}

/** Beside the flow when no step is chosen. */
function Help() {
  return (
    <section aria-labelledby="help-title" className="flex flex-col items-center gap-2 px-2 py-10 text-center">
      <span aria-hidden className="mb-1 flex size-10 items-center justify-center rounded-full bg-muted">
        <MousePointerClick className="size-5 text-muted-foreground" />
      </span>
      <h2 id="help-title" className="font-bold">
        Choose a step to change it
      </h2>
      <p className="max-w-xs text-sm text-muted-foreground">
        What starts it is at the top. A + between steps adds an email, a text, a wait, a check with two paths, a tag or a task.
      </p>
      <p className="max-w-xs text-sm text-muted-foreground">Nothing changes for leads until it&apos;s published. Try it on a lead first to see what it would send.</p>
    </section>
  );
}

/** Below a laptop's width: the steps in words (changing them needs the bigger screen). */
function Outline({ definition: d }: { definition: Definition }) {
  const list = (steps: Step[], depth: number): React.ReactNode => (
    <ol className={cn("flex flex-col gap-2", depth > 0 && "mt-2 border-l-2 pl-3")}>
      {steps.map((s) => {
        const w = describeStep(s);
        return (
          <li key={s.id} className="text-sm">
            <p className={cn("break-words", w.kind === "send" && "font-semibold")}>
              <StepWords text={w.text} />
            </p>
            {s.type === "if" && (
              <>
                <p className="mt-1 text-xs font-semibold text-muted-foreground">Yes</p>
                {list(s.then, depth + 1)}
                {s.else?.length ? (
                  <>
                    <p className="mt-2 text-xs font-semibold text-muted-foreground">Otherwise</p>
                    {list(s.else, depth + 1)}
                  </>
                ) : null}
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
  return (
    <div className="flex flex-col gap-4 lg:hidden">
      <p className="flex items-start gap-2 rounded-xl border px-3 py-2 text-sm">
        <Laptop aria-hidden className="mt-0.5 size-4 shrink-0" />
        To change the steps, open this on a computer (or a tablet held sideways). Details, Try it and the history all work here.
      </p>
      <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
        <p className="text-sm font-semibold">{describeTrigger(d)}:</p>
        {list(d.steps, 0)}
      </div>
    </div>
  );
}

/**
 * "It's done when they're tagged …": tagging them ends the run at once, and "Who's been through it" is
 * filtered by it. A blank tag clears it; blank words fall back to plain ones.
 */
function GoalEditor({ definition: d, onChange, tags }: { definition: Definition; onChange: (d: Definition) => void; tags: string[] }) {
  const set = (patch: Partial<NonNullable<Definition["goal"]>>) => {
    const next = { ...(d.goal ?? { tag: "" }), ...patch };
    for (const k of ["reached", "notReached"] as const) if (!next[k]?.trim()) delete next[k];
    const { goal: _, ...rest } = d;
    void _;
    onChange(next.tag.trim() ? { ...rest, goal: next } : rest);
  };
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <p className="text-sm font-semibold" id="goal-title">
        It&apos;s done when they&apos;re tagged <span className="font-normal text-muted-foreground">(optional)</span>
      </p>
      <TagInput id="goal-tag" label="It's done when they're tagged" value={d.goal?.tag ?? ""} onChange={(tag) => set({ tag })} tags={tags} />
      {d.goal && (
        <div className="grid gap-3 pt-1 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="goal-reached" className="text-sm">
              Call those who are
            </label>
            <Input id="goal-reached" value={d.goal.reached ?? ""} maxLength={60} placeholder={`Tagged “${d.goal.tag}”`} onChange={(e) => set({ reached: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="goal-not" className="text-sm">
              And those who never are
            </label>
            <Input id="goal-not" value={d.goal.notReached ?? ""} maxLength={60} placeholder="Went through every step" onChange={(e) => set({ notReached: e.target.value })} />
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Tagging them ends it at once. “Who&apos;s been through it” sorts everyone by it.</p>
    </div>
  );
}

function SettingsTab({
  doc,
  setDoc,
  files,
  tags,
  folders,
  summary,
  canArchive,
  onArchived,
}: {
  doc: Doc;
  setDoc: (fn: (d: Doc) => Doc) => void;
  files: React.ReactNode;
  tags: string[];
  folders: string[];
  summary: AutomationSummary;
  canArchive: boolean;
  onArchived: () => void;
}) {
  const [archiving, setArchiving] = useState(false);
  const [busy, start] = useTransition();
  const d = doc.definition;
  const setDef = (next: Definition) => setDoc((x) => ({ ...x, definition: next }));
  const exits = new Set(d.exits);
  // The Settings pages' pattern: a surface per group (Panel), rows divided by hairlines. From xl, About it and
  // the files in the left column, the long start-and-stop panel in the right, so neither leaves a hole (at lg
  // half the page is too narrow for a file's long name); narrower, one under another: about, what starts it,
  // the files.
  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      <h2 className="sr-only">Settings</h2>
      <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-6">
      <SettingsPanel id="about" title="About it">
        <div className="flex flex-col gap-4 px-5 py-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="a-name" className="text-sm font-semibold">
              Name
            </label>
            <Input id="a-name" value={doc.name} maxLength={120} onChange={(e) => setDoc((x) => ({ ...x, name: e.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="a-desc" className="text-sm font-semibold">
              What it&apos;s for <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <Textarea id="a-desc" value={doc.description} maxLength={600} rows={3} onChange={(e) => setDoc((x) => ({ ...x, description: e.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="a-folder" className="text-sm font-semibold">
              Folder <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <FolderPicker id="a-folder" value={doc.folder} folders={folders} onChange={(folder) => setDoc((x) => ({ ...x, folder: folder?.trim() ? folder : null }))} />
          </div>
          <p className="text-sm text-muted-foreground">
            {summary.source === "custom"
              ? "Made in Spiral OS."
              : summary.customized
                ? "It came with Spiral OS and has been changed here, so it no longer follows the version in the code."
                : "It came with Spiral OS (rebuilt from HighLevel). Once a change here is published, it's yours to keep."}
          </p>
        </div>
        {canArchive && (
          <div className="flex flex-col gap-2 px-5 py-4">
            <h4 className="text-sm font-semibold">Archive it</h4>
            <p className="text-sm text-muted-foreground">It switches Off, anyone in it stops, and it leaves the list. Its history stays on each lead.</p>
            {archiving ? (
              <div role="group" aria-label="Archive this automation" className="flex flex-wrap items-center gap-2 text-sm">
                Archive {doc.name}?
                <span className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      start(async () => {
                        try {
                          const r = await archiveAction({ key: summary.key });
                          if (!r) return;
                          if (!r.ok) return void toast.error(r.error);
                          toast("Archived");
                          onArchived();
                        } catch (error) {
                          actionFailed(error);
                        }
                      })
                    }
                  >
                    Archive
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setArchiving(false)}>
                    Keep it
                  </Button>
                </span>
              </div>
            ) : (
              <Button variant="outline" size="sm" className="self-start" onClick={() => setArchiving(true)}>
                Archive…
              </Button>
            )}
          </div>
        )}
      </SettingsPanel>
      <div className="order-last min-w-0 xl:order-none">{files}</div>
      </div>

      <SettingsPanel id="start" title="What starts it, and what stops it">
        <div className="px-5 py-4">
          <TriggerEditor definition={d} onChange={setDef} tags={tags} />
        </div>
        <div className="px-5 py-4">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={d.oncePerPerson} onChange={(e) => setDef({ ...d, oncePerPerson: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]" />
            <span>
              <span className="font-semibold">Only once for each person, ever</span>
              <span className="block text-muted-foreground">For a welcome: it never starts again for someone it already ran for.</span>
            </span>
          </label>
        </div>
        <fieldset className="flex flex-col gap-2 px-5 py-4">
          <legend className="float-left mb-2 w-full text-sm font-semibold">It stops early for a lead if</legend>
          {(Object.keys(EXITS) as Exit[]).map((x) => (
            <label key={x} className="inline-flex min-h-6 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={exits.has(x)}
                onChange={(e) => setDef({ ...d, exits: e.target.checked ? [...d.exits, x] : d.exits.filter((y) => y !== x) })}
                className="size-4 shrink-0 accent-[var(--primary)]"
              />
              {EXITS[x].charAt(0).toLowerCase() + EXITS[x].slice(1)}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">Checked the moment it happens, and again right before every email or text.</p>
        </fieldset>
        <GoalEditor definition={d} onChange={setDef} tags={tags} />
      </SettingsPanel>
    </div>
  );
}
