"use client";

import { useState } from "react";
import { CircleCheck, CircleDashed, Mail, MessageSquareText, Pause, Play, Send } from "lucide-react";
import { toast } from "sonner";
import { saveSending, sendTest, setSendingMode, setSendingPaused } from "@/app/(os)/settings/actions";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatE164 } from "@/lib/phone";
import type { Ceiling, MessagingSettings } from "@/lib/messaging/settings";
import { MODE_RANK, type Channel, type SendMode } from "@/lib/messaging/types";
import { Segmented } from "@/components/ui/segmented";
import { LeaveDialog, useUnsavedChanges } from "@/components/shell/unsaved-changes";
import { cn } from "@/lib/utils";
import { Panel, PANELS, ROW, SaveBar, Section, SettingRow } from "./section";

const MODES: { key: SendMode; label: string; short: string; detail: string }[] = [
  { key: "outbox", label: "Off", short: "Off", detail: "Nothing is sent. Messages are kept, marked “Not sent”." },
  { key: "allowlist", label: "Test mode", short: "Test", detail: "Only the team's own addresses and the test list below get them." },
  { key: "live", label: "On", short: "On", detail: "Sent to every lead who hasn't opted out." },
];
const hourLabel = (h: number) => (h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`);
type Status = { connected: boolean; detail: string };

/**
 * The switches for sending: email and texts each Off, Test mode or On (never above what this server
 * allows), pause everything, quiet hours for texts, the daily email limit, the postal address
 * marketing email must carry, and "Send a test to me".
 */
export function SendingSection({
  settings,
  ceiling,
  connections,
  mailSender,
  canEdit,
  production,
}: {
  settings: MessagingSettings;
  ceiling: Ceiling;
  connections: { email: Status; sms: Status };
  mailSender: string;
  canEdit: boolean;
  production: boolean;
}) {
  const [quietStart, setQuietStart] = useState(settings.quietHours.start);
  const [quietEnd, setQuietEnd] = useState(settings.quietHours.end);
  const [cap, setCap] = useState(String(settings.emailDailyCap));
  const [address, setAddress] = useState(settings.companyAddress);
  const savedTests = settings.testAddresses.map((a) => (a.startsWith("+") ? formatE164(a) : a)).join("\n");
  const [tests, setTests] = useState(savedTests);
  const { pending, run } = useLeadAction();
  // The Off/Test/On switches and Pause save at once on their own; the rest waits for "Save changes".
  const saved = JSON.stringify([settings.quietHours.start, settings.quietHours.end, String(settings.emailDailyCap), settings.companyAddress, savedTests]);
  const now = JSON.stringify([quietStart, quietEnd, cap, address, tests]);
  // What was just saved counts as saved until the page's fresh settings arrive (so nothing asks in between).
  const [justSaved, setJustSaved] = useState<{ value: string; over: string } | null>(null);
  const dirty = now !== saved && !(justSaved?.value === now && justSaved.over === saved);
  const paused = settings.paused;
  const undo = () => {
    setQuietStart(settings.quietHours.start);
    setQuietEnd(settings.quietHours.end);
    setCap(String(settings.emailDailyCap));
    setAddress(settings.companyAddress);
    setTests(savedTests);
  };
  // Once the page's fresh copy arrives after a save, the form takes it (the server may tidy what was typed: a
  // number written out, spaces trimmed), so a tidied value never reads as a change.
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    if (justSaved?.value === now) {
      undo();
      setJustSaved(null);
    }
  }
  // Leaving with changes not saved asks first (components/shell/unsaved-changes.tsx).
  const { leaving, leaveNow, stay } = useUnsavedChanges(dirty);

  const save = (then?: () => void) =>
    run(
      () =>
        saveSending({
          quietStart,
          quietEnd,
          emailDailyCap: cap,
          companyAddress: address,
          testAddresses: tests,
        }),
      {
        onOk: () => {
          setJustSaved({ value: now, over: saved });
          toast.success("Saved");
          then?.();
        },
      },
    );

  return (
    <Section
      id="sending"
      title="Sending"
      intro={
        <>
          Email from <span className="font-semibold text-foreground">{mailSender}</span>, texts from Spiral NY&apos;s Twilio numbers.
          {canEdit ? "" : " Only Marcel or OpsLabs can change these."}
        </>
      }
      info="Email goes out through Spiral NY's Google Workspace, texts through Twilio. Each can be Off (kept, marked “Not sent”), in Test mode (only the team and the test list get them) or On. Nothing is ever sent to someone who opted out."
      actions={
        canEdit && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => run(() => setSendingPaused({ paused: !paused }), { onOk: () => toast.success(paused ? "Sending resumed" : "All sending paused") })}
          >
            {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
            {paused ? "Resume all sending" : "Pause all sending"}
          </Button>
        )
      }
    >
      <LeaveDialog
        leaving={leaving}
        busy={pending}
        description="Your changes to Sending aren't saved. Save them to keep them, or leave them behind."
        saveLabel="Save and leave"
        onSaveAndLeave={(go) => save(() => leaveNow(go))}
        onDiscardAndLeave={(go) => {
          undo(); // nothing unsaved now, so nothing asks again
          leaveNow(go);
        }}
        onStay={stay}
      />
      {paused && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-bad/40 bg-card px-4 py-3 text-sm font-semibold">
          <Pause aria-hidden className="size-4 text-bad" />
          All sending is paused. Messages wait (nothing is lost) until you resume.
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col gap-4"
      >
        <div className={PANELS}>
          <Panel
            id="sending-channels"
            title="Email and texts"
            description={
              <>
                Off keeps messages unsent; Test sends only to the team and the test list; On sends to leads. A switch takes effect straight away.
                {!production && (ceiling.email !== "live" || ceiling.sms !== "live") && (
                  <span className="mt-1 block">This is a test copy of Spiral OS: it never sends to leads.</span>
                )}
              </>
            }
          >
            {(["email", "sms"] as const).map((c) => (
              <ChannelRow
                key={c}
                channel={c}
                mode={settings.modes[c]}
                ceiling={ceiling[c]}
                status={connections[c]}
                disabled={!canEdit || pending}
                production={production}
                noAddress={c === "email" && !settings.companyAddress.trim()}
              />
            ))}
          </Panel>
          <Panel id="sending-rules" title="Rules for sending">
            <fieldset disabled={!canEdit || pending} className="divide-y">
              <legend className="sr-only">Rules for sending</legend>
              <SettingRow label="Quiet hours for texts" description="Their time. Outside these hours a text waits for the morning, unless someone sends it anyway.">
                <div className="flex items-center gap-2">
                  <label className="sr-only" htmlFor="quiet-start">
                    Texts from
                  </label>
                  <select id="quiet-start" value={quietStart} onChange={(e) => setQuietStart(Number(e.target.value))} className={cn(selectClass, "w-28")}>
                    {[7, 8, 9, 10, 11].map((h) => (
                      <option key={h} value={h}>
                        {hourLabel(h)}
                      </option>
                    ))}
                  </select>
                  <span className="text-sm text-muted-foreground">to</span>
                  <label className="sr-only" htmlFor="quiet-end">
                    Texts until
                  </label>
                  <select id="quiet-end" value={quietEnd} onChange={(e) => setQuietEnd(Number(e.target.value))} className={cn(selectClass, "w-28")}>
                    {[17, 18, 19, 20, 21].map((h) => (
                      <option key={h} value={h}>
                        {hourLabel(h)}
                      </option>
                    ))}
                  </select>
                </div>
              </SettingRow>
              <SettingRow label="Emails a day, at most" htmlFor="email-cap" description="Google stops a mailbox at 2,000 a day. Past this number, email waits a little.">
                <Input id="email-cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value.replace(/\D/g, ""))} className="h-9 max-w-40" />
              </SettingRow>
              <SettingRow label="Postal address" htmlFor="company-address" description="US law (CAN-SPAM) requires it at the bottom of every automated or marketing email.">
                <Input id="company-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, city, state, ZIP" maxLength={200} className="h-9 max-w-xl" />
              </SettingRow>
              <SettingRow label="Test list" htmlFor="test-addresses" description="In Test mode these get messages too, along with the team's own login emails and cells.">
                <Textarea id="test-addresses" value={tests} onChange={(e) => setTests(e.target.value)} rows={3} placeholder="One email or phone number per line" className="max-w-xl" />
              </SettingRow>
            </fieldset>
          </Panel>
        </div>
        {/* Saves the rules (the switches save on their own); a direct child of the form, so it can float. */}
        {canEdit && <SaveBar dirty={dirty} pending={pending} onUndo={undo} />}
      </form>
    </Section>
  );
}

/** One channel: whether it's connected, Off / Test / On (never above what this server allows), and a test to yourself. */
function ChannelRow({
  channel,
  mode,
  ceiling,
  status,
  disabled,
  production,
  noAddress,
}: {
  channel: Channel;
  mode: SendMode;
  ceiling: SendMode;
  status: Status;
  disabled: boolean;
  production: boolean;
  /** Email On needs Spiral NY's saved postal address first (the server refuses without it too). */
  noAddress: boolean;
}) {
  const Icon = channel === "email" ? Mail : MessageSquareText;
  const { pending, run } = useLeadAction();
  const name = channel === "email" ? "Email" : "Texts";
  const capped = MODE_RANK[ceiling] < MODE_RANK.live;
  const ceilingLabel = MODES.find((m) => m.key === ceiling)!.label;
  const why = production
    ? `This server allows up to “${ceilingLabel}” for ${name.toLowerCase()} (set where Spiral OS is hosted).`
    : `A test copy of Spiral OS never sends to leads: “${ceilingLabel}” at most.`;
  const test = () =>
    run(() => sendTest({ channel }), {
      onOk: (r) => {
        if (r.status === "sent" || r.status === "delivered") toast.success(channel === "email" ? "Test email sent to you" : "Test text sent to you");
        else toast(r.status === "held" ? "Kept, not sent" : "Not sent", { description: r.note ?? undefined });
      },
    });
  const current = MODES.find((m) => m.key === mode)!;
  // Like an automation's switch: applies at once; On (real leads) asks first, in place.
  const [asking, setAsking] = useState(false);
  const setMode = (m: SendMode, confirmed = false) => {
    if (m === mode) return;
    if (m === "live" && !confirmed) return setAsking(true);
    setAsking(false);
    run(() => setSendingMode({ channel, mode: m }), {
      onOk: () => toast.success(`${name}: ${MODES.find((x) => x.key === m)!.label}`),
    });
  };
  return (
    <div className={ROW}>
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">{name}</p>
          <p className="mt-1 flex items-start gap-1.5 text-[13px] leading-snug">
            {status.connected ? (
              <CircleCheck aria-hidden className="mt-px size-3.5 shrink-0 text-good" />
            ) : (
              <CircleDashed aria-hidden className="mt-px size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="text-muted-foreground">{status.detail}</span>
          </p>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            label={`${name}: who gets them`}
            value={mode}
            onChange={(m) => setMode(m)}
            disabled={disabled || pending}
            manual
            options={MODES.map((m) => {
              const above = MODE_RANK[m.key] > MODE_RANK[ceiling];
              return { key: m.key, label: m.short, disabled: above, reason: above ? why : undefined };
            })}
          />
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={test}>
            <Send aria-hidden />
            Send a test to me
          </Button>
        </div>
        {asking && noAddress && (
          <div role="group" aria-label={`Switch ${name.toLowerCase()} on`} className="flex max-w-md flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
            <p>Add Spiral NY&rsquo;s postal address below and save it first: US law requires it on every automated email.</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setAsking(false)}>
                OK
              </Button>
            </div>
          </div>
        )}
        {asking && !noAddress && (
          <div role="group" aria-label={`Switch ${name.toLowerCase()} on`} className="flex max-w-md flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
            <p>
              {channel === "email" ? "Emails" : "Texts"} will go to real leads from now on (never to anyone who opted out). Switch {name.toLowerCase()} on?
            </p>
            <div className="flex gap-2">
              <Button type="button" size="sm" disabled={pending} onClick={() => setMode("live", true)}>
                Switch on
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        <p className="text-[13px] leading-snug text-muted-foreground">
          <span className="font-semibold text-foreground">{current.label}:</span> {current.detail}
          {capped && production && <span className="block">{why}</span>}
        </p>
      </div>
    </div>
  );
}
