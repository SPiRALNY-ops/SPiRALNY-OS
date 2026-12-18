"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Info, Plus } from "lucide-react";
import { toast } from "sonner";
import { catchUpMeetingsAction, createAutomationAction, setAutomationMode } from "@/app/(os)/settings/automation-actions";
import { EVENTS } from "@/components/automations/config";
import { Input } from "@/components/ui/input";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { goalWords } from "@/lib/automations/definition";
import { describeTrigger } from "@/lib/automations/describe";
import type { Mode } from "@/lib/automations/engine";
import type { AutomationSummary } from "@/lib/automations/queries";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { FolderPicker } from "@/components/automations/folder-picker";
import { hint, Section } from "./section";

const MODES: { key: Mode; label: string }[] = [
  { key: "off", label: "Off" },
  { key: "test", label: "Test" },
  { key: "on", label: "On" },
];

/** "3 in it now, 12 finished in the last 30 days." (Nothing when nobody has been through it.) */
export function runCounts(a: Pick<AutomationSummary, "active" | "finished" | "reached" | "stopped" | "failed" | "mode" | "definition">): string {
  const now = a.active ? `${a.active} in it now${a.mode === "test" ? " (testing)" : ""}` : "";
  const and = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? ""));
  const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  // With a goal, the finished ones say which way it went, in the automation's own words.
  if (a.definition.goal) {
    const words = goalWords(a.definition.goal);
    const ended = [
      a.reached ? `${a.reached} ${lower(words.reached)}` : "",
      a.finished - a.reached ? `${a.finished - a.reached} ${lower(words.notReached)}` : "",
      a.stopped ? `${a.stopped} stopped early` : "",
      a.failed ? `${a.failed} failed` : "",
    ].filter(Boolean);
    const first = now ? `${now.charAt(0).toUpperCase()}${now.slice(1)}.` : "";
    return [first, ended.length ? `In the last 30 days: ${and(ended)}.` : ""].filter(Boolean).join(" ");
  }
  const parts = [now, a.finished ? `${a.finished} finished` : "", a.stopped ? `${a.stopped} stopped early` : "", a.failed ? `${a.failed} failed` : ""].filter(Boolean);
  if (!parts.length) return "";
  const text = and(parts);
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${a.finished || a.stopped || a.failed ? " in the last 30 days" : ""}.`;
}

/**
 * Off, Test or On for one automation. On sends to real leads, so it asks first, in place.
 * Test runs beside HighLevel and records what it would send, sending nothing.
 */
export function ModeSwitch({
  automationKey,
  name,
  mode,
  canEdit,
  className,
}: {
  automationKey: string;
  name: string;
  mode: Mode;
  canEdit: boolean;
  className?: string;
}) {
  const [asking, setAsking] = useState(false);
  // Going live with a meeting automation: the meetings already booked it could start for.
  const [catchUp, setCatchUp] = useState(0);
  const { pending, run } = useLeadAction();
  // On is only ever confirmed by the "Switch on" button, never by choosing On a second time.
  const change = (m: Mode, confirmed = false) => {
    if (m === mode) return;
    if (m === "on" && !confirmed) return setAsking(true);
    setAsking(false);
    run(() => setAutomationMode({ key: automationKey, mode: m }), {
      onOk: (r) => {
        toast.success(m === "on" ? `${name} is on` : m === "test" ? `${name} is testing` : `${name} is off`, {
          description: r.canceled ? `${r.canceled} ${r.canceled === 1 ? "run" : "runs"} in progress ended.` : undefined,
        });
        setCatchUp(m !== "off" ? r.meetings : 0);
      },
    });
  };
  return (
    <div className={cn("flex flex-col items-start gap-2 sm:items-end", className)}>
      <Segmented
        label={`${name}: Off, Test or On`}
        value={mode}
        onChange={(m) => change(m)}
        disabled={!canEdit || pending}
        manual
        options={MODES.map((m) => ({ key: m.key, label: m.label }))}
      />
      {catchUp > 0 && (
        <div role="group" aria-label={`Start ${name} for meetings already booked`} className="flex max-w-xs flex-col gap-2 rounded-xl border bg-card p-3 text-sm sm:items-end sm:text-right">
          <p>
            {catchUp === 1 ? "1 meeting is" : `${catchUp} meetings are`} already booked. Start it for {catchUp === 1 ? "it" : "them"} too?
            {mode === "test" ? " (Test sends nothing.)" : " Reminders whose time has passed are skipped."}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                run(() => catchUpMeetingsAction({ key: automationKey }), {
                  onOk: (r) => {
                    setCatchUp(0);
                    if (r.queued) toast.success(`Starting it for ${r.queued} ${r.queued === 1 ? "meeting" : "meetings"}`, { description: "Within half a minute; each lead's record shows it." });
                    else toast.success("Every booked meeting has it already");
                  },
                })
              }
            >
              Start it for them
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCatchUp(0)}>
              Not now
            </Button>
          </div>
        </div>
      )}
      {asking && (
        <div role="group" aria-label={`Switch ${name} on`} className="flex max-w-xs flex-col gap-2 rounded-xl border bg-card p-3 text-sm sm:items-end sm:text-right">
          <p>This sends real emails and texts to leads from now on (when sending is switched on). Switch it on?</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={pending} onClick={() => change("on", true)}>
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

/**
 * Settings → Automations: grouped by folder, one row each (the row opens it in the builder) with what
 * starts it, how many are in it, whether changes wait to be published, and its Off / Test / On.
 * "New automation" starts one from a name and what starts it, then opens it in the builder.
 */
export function AutomationsSection({
  automations,
  canEdit,
  sendingOff,
  folders,
}: {
  automations: AutomationSummary[];
  canEdit: boolean;
  sendingOff: boolean;
  folders: string[];
}) {
  const [creating, setCreating] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  /** Cancel or Escape: the focus goes back to "New automation". */
  const stopCreating = () => {
    setCreating(false);
    requestAnimationFrame(() => newButton.current?.focus());
  };
  const groups = new Map<string, AutomationSummary[]>();
  for (const a of automations) {
    const f = a.folder ?? "Other";
    groups.set(f, [...(groups.get(f) ?? []), a]);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b)));
  return (
    <Section
      id="automations"
      title="Automations"
      intro={<>Welcome emails, meeting reminders and follow-ups that run on their own.{canEdit ? "" : " Only Marcel or OpsLabs can switch them."}</>}
      info="Each starts Off. Test shows what it would send and sends nothing; On sends to real leads. Open one to change its steps in the builder; changes go live when Marcel or OpsLabs publishes them."
      actions={
        !creating && (
          <Button ref={newButton} variant="outline" onClick={() => setCreating(true)}>
            <Plus aria-hidden className="size-4" />
            New automation
          </Button>
        )
      }
    >
      {sendingOff && (
        <p className="flex items-start gap-2 rounded-xl border bg-card px-4 py-3 text-sm">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            Sending is switched off, so anything an automation sends is kept in the lead’s conversation, marked “Not sent”.{" "}
            <Link href="/settings/sending" className="font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
              Sending
            </Link>
          </span>
        </p>
      )}
      {creating && <NewAutomation folders={folders} onCancel={stopCreating} />}
      {/* A panel per folder, a row per automation (the whole row opens it); from 2xl the folders flow
          into two columns, so each switch sits near its name. */}
      <div className="2xl:columns-2 2xl:gap-6 [&>*]:mb-6 [&>*]:break-inside-avoid">
        {ordered.map(([folder, list], fi) => (
          <section key={folder} aria-labelledby={`automation-folder-${fi}`} className="rounded-2xl border bg-card">
            <h3 id={`automation-folder-${fi}`} className="flex items-baseline gap-2 border-b px-5 py-3 text-sm font-bold">
              {folder}
              <span className="font-normal text-muted-foreground tabular">{list.length}</span>
            </h3>
            <ul className="divide-y">
              {list.map((a) => {
                const counts = a.unpublished ? null : runCounts(a);
                return (
                  <li
                    key={a.key}
                    className="group relative grid items-center gap-x-6 gap-y-2 px-5 py-2.5 transition-colors hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_auto_auto_1rem]"
                  >
                    {/* Below lg the chevron sits beside the name (the row's last column is from lg). */}
                    <div className="flex min-w-0 items-center gap-2">
                    <div className="min-w-0 flex-1">
                      {/* The name wraps (never cut); what starts it is one line (two on a phone), its whole text on hover. */}
                      <h4 className="text-sm font-semibold break-words">
                        <Link
                          href={`/settings/automations/${a.key}`}
                          className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
                        >
                          {a.name}
                        </Link>
                      </h4>
                      <p className="text-[13px] text-muted-foreground max-sm:line-clamp-2 sm:truncate" title={safeTrigger(a)}>
                        {safeTrigger(a)}
                      </p>
                    </div>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground lg:hidden" />
                    </div>
                    <p className="flex max-w-64 min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-right text-xs text-muted-foreground max-lg:hidden">
                      {a.unpublished ? (
                        <span className="rounded-full border bg-card px-2 py-0.5 font-semibold text-foreground">Never published</span>
                      ) : (
                        <>
                          {counts && <span className="truncate">{counts}</span>}
                          {a.draftSavedAt && <span className="rounded-full border bg-card px-2 py-0.5 font-semibold text-foreground">Changes not published</span>}
                        </>
                      )}
                    </p>
                    {a.unpublished ? (
                      <p className="text-xs text-muted-foreground sm:text-right">Off until it&apos;s published</p>
                    ) : (
                      <ModeSwitch
                        className="relative z-10"
                        automationKey={a.key}
                        name={a.name}
                        mode={a.mode}
                        canEdit={canEdit}
                      />
                    )}
                    <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 max-lg:hidden" />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Section>
  );
}

const safeTrigger = (a: AutomationSummary) => {
  try {
    return describeTrigger(a.definition);
  } catch {
    return "Not finished yet";
  }
};

/** "New automation": a name, what starts it and a folder; then the builder opens. */
function NewAutomation({ folders, onCancel }: { folders: string[]; onCancel: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [event, setEvent] = useState<string>(EVENTS[0].event);
  const [folder, setFolder] = useState("");
  const { pending, run } = useLeadAction();
  return (
    <form
      aria-label="New automation"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createAutomationAction({ name, folder: folder.trim() || null, event }), {
          onOk: (r) => router.push(`/settings/automations/${r.key}`),
        });
      }}
      onKeyDown={(e) => {
        // Escape closes an open folder list first, then the form.
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        onCancel();
      }}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5"
    >
      <h3 className="font-bold">New automation</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="new-a-name" className="text-sm font-semibold">
            Name
          </label>
          <Input id="new-a-name" autoFocus value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} placeholder="Thank-you after a meeting" />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="new-a-event" className="text-sm font-semibold">
            Starts when
          </label>
          <select id="new-a-event" value={event} onChange={(e) => setEvent(e.target.value)} className="h-9 rounded-md border border-input bg-card px-2.5 text-sm">
            {EVENTS.map((x) => (
              <option key={x.event} value={x.event}>
                {x.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="new-a-folder" className="text-sm font-semibold">
            Folder <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <FolderPicker id="new-a-folder" value={folder || null} folders={folders} onChange={(f) => setFolder(f ?? "")} />
        </div>
      </div>
      <p className={hint}>It starts with one email to write, Off and unpublished, so nothing runs until it&apos;s ready.</p>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || !name.trim()}>
          Create and open
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
