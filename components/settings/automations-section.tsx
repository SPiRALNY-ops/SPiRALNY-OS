"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Info, Plus } from "lucide-react";
import { toast } from "sonner";
import { catchUpMeetingsAction, createAutomationAction, setAutomationMode } from "@/app/(os)/settings/automation-actions";
import { EVENTS } from "@/components/automations/config";
import { Input } from "@/components/ui/input";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { describeTrigger } from "@/lib/automations/describe";
import type { Mode } from "@/lib/automations/engine";
import type { AutomationSummary } from "@/lib/automations/queries";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { hint, Panel, Section } from "./section";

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
export function ModeSwitch({
  automationKey,
  name,
  mode,
  canEdit,
  meetingsBooked = 0,
  className,
}: {
  automationKey: string;
  name: string;
  mode: Mode;
  canEdit: boolean;
  className?: string;
  /** For an automation started by a booked meeting: meetings already booked (offered on going live). */
  meetingsBooked?: number;
}) {
  const [asking, setAsking] = useState(false);
  const [catchUp, setCatchUp] = useState(false);
  const { pending, run } = useLeadAction();
  const change = (m: Mode) => {
    if (m === mode) return;
    if (m === "on" && !asking) return setAsking(true);
    setAsking(false);
    run(() => setAutomationMode({ key: automationKey, mode: m }), {
      onOk: (r) => {
        toast.success(m === "on" ? `${name} is on` : m === "test" ? `${name} is testing` : `${name} is off`, {
          description: r.canceled ? `${r.canceled} ${r.canceled === 1 ? "run" : "runs"} in progress ended.` : undefined,
        });
        setCatchUp(m !== "off" && meetingsBooked > 0);
      },
    });
  };
  return (
    <div className={cn("flex flex-col items-start gap-2 sm:items-end", className)}>
      <Segmented
        label={`${name}: Off, Test or On`}
        value={mode}
        onChange={change}
        disabled={!canEdit || pending}
        options={MODES.map((m) => ({ key: m.key, label: m.label }))}
      />
      {catchUp && (
        <div role="group" aria-label={`Start ${name} for meetings already booked`} className="flex max-w-xs flex-col gap-2 rounded-xl border bg-card p-3 text-sm sm:items-end sm:text-right">
          <p>
            {meetingsBooked === 1 ? "1 meeting is" : `${meetingsBooked} meetings are`} already booked. Start it for {meetingsBooked === 1 ? "it" : "them"} too?
            {mode === "test" ? " (Test sends nothing.)" : " Reminders whose time has passed are skipped."}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                run(() => catchUpMeetingsAction({ key: automationKey }), {
                  onOk: (r) => {
                    setCatchUp(false);
                    toast.success(`Starting it for ${r.queued} ${r.queued === 1 ? "meeting" : "meetings"}`, { description: "Within half a minute; each lead's record shows it." });
                  },
                })
              }
            >
              Start it for them
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCatchUp(false)}>
              Not now
            </Button>
          </div>
        </div>
      )}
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
  meetingsBooked,
}: {
  automations: AutomationSummary[];
  canEdit: boolean;
  sendingOff: boolean;
  folders: string[];
  meetingsBooked: number;
}) {
  const [creating, setCreating] = useState(false);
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
          <Button onClick={() => setCreating(true)}>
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
      {creating && <NewAutomation folders={folders} onCancel={() => setCreating(false)} />}
      <div className="gap-6 2xl:columns-2 [&>*]:mb-6 [&>*]:break-inside-avoid [&>*:last-child]:mb-0">
      {ordered.map(([folder, list]) => (
        <Panel
          key={folder}
          id={`folder-${folder}`}
          title={
            <>
              {folder} <span className="ml-1 font-normal text-muted-foreground">{list.length}</span>
            </>
          }
        >
          <ul className="divide-y">
            {list.map((a) => (
              <li
                key={a.key}
                className="group relative flex flex-col gap-3 px-5 py-3.5 transition-colors last:rounded-b-2xl hover:bg-muted/40 sm:flex-row sm:items-center sm:gap-6"
              >
                <div className="min-w-0 flex-1">
                  <h4 className="text-sm font-semibold">
                    <Link
                      href={`/settings/automations/${a.key}`}
                      className="after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
                    >
                      {a.name}
                    </Link>
                  </h4>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">{safeTrigger(a)}.</p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    {a.unpublished ? (
                      <span className="rounded-full border bg-card px-2 py-0.5 font-semibold text-foreground">Never published</span>
                    ) : (
                      <>
                        <span>{runCounts(a)}</span>
                        {a.draftSavedAt && <span className="rounded-full border bg-card px-2 py-0.5 font-semibold text-foreground">Changes not published</span>}
                      </>
                    )}
                    {lastChanged(a) && <span>Last changed {lastChanged(a)}.</span>}
                  </p>
                </div>
                {a.unpublished ? (
                  <p className="text-xs text-muted-foreground sm:max-w-40 sm:text-right">Off until it&apos;s published.</p>
                ) : (
                  <ModeSwitch
                    className="relative z-10"
                    automationKey={a.key}
                    name={a.name}
                    mode={a.mode}
                    canEdit={canEdit}
                    meetingsBooked={a.definition.trigger?.event === "appointment.booked" ? meetingsBooked : 0}
                  />
                )}
              </li>
            ))}
          </ul>
        </Panel>
      ))}
      </div>
    </Section>
  );
}

/** "Dec 2" (or "Dec 2, 2025"): the latest saved draft, or when it was last published. */
function lastChanged(a: AutomationSummary): string | null {
  const at = a.draftSavedAt ?? a.publishedAt;
  if (!at) return null;
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "America/New_York" }).format(d);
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
          <input id="new-a-folder" list="new-a-folders" value={folder} maxLength={60} onChange={(e) => setFolder(e.target.value)} className="h-9 rounded-md border border-input bg-card px-3 text-sm" />
          <datalist id="new-a-folders">
            {folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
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
