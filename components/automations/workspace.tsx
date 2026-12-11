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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { panelId, tabId, UnderlineTabs } from "@/components/ui/underline-tabs";
import { actionFailed } from "@/components/leads/use-lead-action";
import { setLeaveGuard } from "@/components/shell/leave-guard";
import type { Draft } from "@/lib/automations/builder";
import { EXITS, type Definition, type Exit, type Step } from "@/lib/automations/definition";
import { describeStep, describeTrigger } from "@/lib/automations/describe";
import { StepWords } from "./step-words";
import type { AutomationSummary } from "@/lib/automations/queries";
import { allIds, findStep, insertStep, moveStep, newStep, positionOf, removeStep, replaceStep, type ListRef } from "@/lib/automations/tree";
import { definitionProblems } from "@/lib/automations/validate";
import { cn } from "@/lib/utils";
import { TriggerEditor } from "./conditions";
import { isMeetingEvent } from "./config";
import { Flow, type Selection } from "./flow";
import { FolderPicker } from "./folder-picker";
import { RunList, StepLog, type LabeledRun } from "./history";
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
  runs: LabeledRun[];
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

  // Leaving with unsaved changes asks first: the browser asks on a reload or a closed tab; a link
  // inside Spiral OS (the sidebar, a breadcrumb), Quick find, Sign out (`leave`) and Back wait for
  // "Leave without saving?". Back: while there are changes, a copy of this page's history entry sits
  // on top, so Back lands on this same page, takes the copy off and asks.
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const copyOnTop = useRef(false);
  const afterPop = useRef<(() => void) | null>(null);
  const putCopy = () => {
    if (copyOnTop.current) return;
    history.pushState(history.state, "", location.href);
    copyOnTop.current = true;
  };
  /** Takes the copy off first (so Back from where they go is one step), then goes. */
  const leaveNow = (go: () => void) => {
    if (!copyOnTop.current) return go();
    copyOnTop.current = false;
    afterPop.current = go;
    history.back();
  };
  const stay = () => {
    setLeaving(null);
    if (dirty) putCopy();
  };
  useEffect(() => {
    const pop = () => {
      const go = afterPop.current;
      afterPop.current = null;
      if (go) return go();
      if (!copyOnTop.current) return;
      copyOnTop.current = false;
      setLeaving({ go: () => history.back() });
    };
    addEventListener("popstate", pop);
    return () => removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const here = location.href;
    if (!copyOnTop.current) {
      history.pushState(history.state, "", here);
      copyOnTop.current = true;
    }
    const off = setLeaveGuard((go) => setLeaving({ go }));
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
      e.preventDefault();
      e.stopPropagation(); // before Next's own link handler sees it
      const to = url.pathname + url.search + url.hash;
      setLeaving({ go: () => router.push(to) });
    };
    addEventListener("beforeunload", warn);
    document.addEventListener("click", click, true);
    return () => {
      off();
      removeEventListener("beforeunload", warn);
      document.removeEventListener("click", click, true);
      // Saved or discarded here (nothing to ask about now): the copy comes off, so Back is one step.
      if (copyOnTop.current && !afterPop.current && location.href === here) {
        copyOnTop.current = false;
        history.back();
      }
    };
  }, [dirty, router]);

  const setDef = (next: Definition) => setDoc((x) => ({ ...x, definition: next }));
  const setSteps = (steps: Step[]) => setDef({ ...d, steps });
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
    } else if (/name|starts/i.test(p)) setTab("settings");
  };

  return (
    <div ref={root} className="flex flex-col gap-5">
      <Dialog open={leaving !== null} onOpenChange={(open) => !open && stay()}>
        <DialogContent showCloseButton={false} className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Leave without saving?</DialogTitle>
            <DialogDescription>Your changes to this automation aren&apos;t saved. Save them as a draft to keep them, or leave them behind.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-wrap gap-2 sm:justify-start">
            <Button
              disabled={busy}
              onClick={() => {
                const to = leaving!;
                save(async () => {
                  setLeaving(null);
                  leaveNow(to.go);
                });
              }}
            >
              {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
              Save draft and leave
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                const to = leaving!;
                setLeaving(null);
                setDoc(baseline!); // nothing unsaved now, so nothing asks again
                leaveNow(to.go);
              }}
            >
              Leave without saving
            </Button>
            <Button variant="ghost" onClick={stay}>
              Stay
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
            { key: "people", label: "Who's been through it", count: runs.length || undefined },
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
                  problem={byStep.get(step.id)}
                  canUp={pos.index > 0}
                  canDown={pos.index < pos.length - 1}
                  onChange={(next) => setSteps(replaceStep(d.steps, step.id, next))}
                  onMove={(by) => setSteps(moveStep(d.steps, step.id, by))}
                  onRemove={() => {
                    setSteps(removeStep(d.steps, step.id));
                    setSelected(null);
                  }}
                  ctx={{ tags, meeting: isMeetingEvent(d.trigger.event), formTrigger: d.trigger.event === "form.submitted", companyAddress }}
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
            <TryIt definition={d} timeZone={timeZone} />
          </Panel>
        )}
        {tab === "people" && (
          <Panel base={`automation-${summary.key}`} tab="people">
            <RunList runs={runs} />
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

function SettingsTab({
  doc,
  setDoc,
  tags,
  folders,
  summary,
  canArchive,
  onArchived,
}: {
  doc: Doc;
  setDoc: (fn: (d: Doc) => Doc) => void;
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
  // The Settings pages' pattern: a surface per group (Panel), rows divided by hairlines.
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <h2 className="sr-only">Settings</h2>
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

      <SettingsPanel id="start" title="What starts it, and what stops it">
        <div className="px-5 py-4">
          <TriggerEditor definition={d} onChange={setDef} tags={tags} />
        </div>
        <div className="px-5 py-4">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={d.oncePerPerson} onChange={(e) => setDef({ ...d, oncePerPerson: e.target.checked })} className="mt-0.5 size-4 accent-[var(--primary)]" />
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
                className="size-4 accent-[var(--primary)]"
              />
              {EXITS[x].charAt(0).toLowerCase() + EXITS[x].slice(1)}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">Checked the moment it happens, and again right before every email or text.</p>
        </fieldset>
      </SettingsPanel>
    </div>
  );
}
