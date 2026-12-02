"use client";

import { useState } from "react";
import { CircleCheck, CircleDashed, Mail, MessageSquareText, Pause, Play, Send } from "lucide-react";
import { toast } from "sonner";
import { saveSending, sendTest } from "@/app/(os)/settings/actions";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatE164 } from "@/lib/phone";
import type { Ceiling, MessagingSettings } from "@/lib/messaging/settings";
import { MODE_RANK, type Channel, type SendMode } from "@/lib/messaging/types";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { fieldLabel, hint, Section } from "./section";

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
  const [modes, setModes] = useState(settings.modes);
  const [paused, setPaused] = useState(settings.paused);
  const [quietStart, setQuietStart] = useState(settings.quietHours.start);
  const [quietEnd, setQuietEnd] = useState(settings.quietHours.end);
  const [cap, setCap] = useState(String(settings.emailDailyCap));
  const [address, setAddress] = useState(settings.companyAddress);
  const [tests, setTests] = useState(settings.testAddresses.map((a) => (a.startsWith("+") ? formatE164(a) : a)).join("\n"));
  const { pending, run } = useLeadAction();
  const saved = JSON.stringify([
    settings.modes,
    settings.quietHours.start,
    settings.quietHours.end,
    String(settings.emailDailyCap),
    settings.companyAddress,
    settings.testAddresses.map((a) => (a.startsWith("+") ? formatE164(a) : a)).join("\n"),
  ]);
  const dirty = JSON.stringify([modes, quietStart, quietEnd, cap, address, tests]) !== saved;

  const save = (over: { paused?: boolean } = {}) =>
    run(
      () =>
        saveSending({
          modes,
          paused: over.paused ?? paused,
          quietStart,
          quietEnd,
          emailDailyCap: cap,
          companyAddress: address,
          testAddresses: tests,
        }),
      { onOk: () => toast.success("Saved") },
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
          <Button type="button" variant="outline" disabled={pending} onClick={() => (setPaused(!paused), save({ paused: !paused }))}>
            {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
            {paused ? "Resume all sending" : "Pause all sending"}
          </Button>
        )
      }
    >
      {paused && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-bad/40 bg-card px-4 py-3 text-sm font-semibold">
          <Pause aria-hidden className="size-4 text-bad" />
          All sending is paused. Messages wait (nothing is lost) until you resume.
        </p>
      )}
      <div className="divide-y rounded-2xl border bg-card">
        {(["email", "sms"] as const).map((c) => (
          <ChannelRow
            key={c}
            channel={c}
            mode={modes[c]}
            ceiling={ceiling[c]}
            status={connections[c]}
            disabled={!canEdit || pending}
            production={production}
            onMode={(m) => setModes((x) => ({ ...x, [c]: m }))}
          />
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col gap-5"
      >
        <div className="rounded-2xl border bg-card p-4 sm:p-5">
          <h3 className="mb-4 font-bold">Rules for sending</h3>
          <fieldset disabled={!canEdit || pending} className="grid gap-5 sm:grid-cols-2">
            <legend className="sr-only">Rules for sending</legend>
            <div className="flex flex-col gap-1.5">
              <span className={fieldLabel}>Quiet hours for texts</span>
              <div className="flex items-center gap-2">
                <label className="sr-only" htmlFor="quiet-start">
                  Texts from
                </label>
                <select id="quiet-start" value={quietStart} onChange={(e) => setQuietStart(Number(e.target.value))} className={selectClass}>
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
                <select id="quiet-end" value={quietEnd} onChange={(e) => setQuietEnd(Number(e.target.value))} className={selectClass}>
                  {[17, 18, 19, 20, 21].map((h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </select>
              </div>
              <p className={hint}>Their time. Outside these hours a text waits for the morning, unless someone chooses to send it anyway.</p>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="email-cap" className={fieldLabel}>
                Emails a day, at most
              </label>
              <Input id="email-cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value.replace(/\D/g, ""))} className="h-9 max-w-40" />
              <p className={hint}>Google stops a mailbox at 2,000 a day. Past this number, email waits a little.</p>
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="company-address" className={fieldLabel}>
                Spiral NY&apos;s postal address
              </label>
              <Input
                id="company-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Street, city, state, ZIP"
                maxLength={200}
                className="h-9"
              />
              <p className={hint}>US law (CAN-SPAM) requires it at the bottom of every automated or marketing email.</p>
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="test-addresses" className={fieldLabel}>
                Test list
              </label>
              <Textarea
                id="test-addresses"
                value={tests}
                onChange={(e) => setTests(e.target.value)}
                rows={3}
                placeholder="One email or phone number per line"
                className="max-w-xl"
              />
              <p className={hint}>In Test mode, these get messages too (along with everyone&apos;s own login email and cell).</p>
            </div>
          </fieldset>
        </div>
        {canEdit && (
          <div className={cn("z-10 flex items-center justify-end gap-3", dirty && "sticky bottom-4")}>
            {dirty && <p className="text-sm text-muted-foreground">Changes not saved yet</p>}
            <Button type="submit" disabled={pending || !dirty} className={cn(dirty && "shadow-md")}>
              {dirty ? "Save changes" : "Saved"}
            </Button>
          </div>
        )}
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
  onMode,
}: {
  channel: Channel;
  mode: SendMode;
  ceiling: SendMode;
  status: Status;
  disabled: boolean;
  production: boolean;
  onMode: (m: SendMode) => void;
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
  return (
    <div className="flex flex-col gap-3 p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
            <Icon className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="font-bold">{name}</p>
            <p className="mt-0.5 flex items-start gap-1.5 text-sm">
              {status.connected ? (
                <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-good" />
              ) : (
                <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              )}
              <span className={status.connected ? undefined : "text-muted-foreground"}>{status.detail}</span>
            </p>
          </div>
        </div>
        <Segmented
          label={`${name}: who gets them`}
          value={mode}
          onChange={onMode}
          disabled={disabled}
          options={MODES.map((m) => {
            const above = MODE_RANK[m.key] > MODE_RANK[ceiling];
            return { key: m.key, label: m.short, disabled: above, reason: above ? why : undefined };
          })}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 sm:pl-12">
        <p className="text-sm">
          <span className="font-semibold">{MODES.find((m) => m.key === mode)!.label}:</span>{" "}
          <span className="text-muted-foreground">{MODES.find((m) => m.key === mode)!.detail}</span>
          {capped && <span className="mt-0.5 block text-xs text-muted-foreground">{why}</span>}
        </p>
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={test}>
          <Send aria-hidden />
          Send a test to me
        </Button>
      </div>
    </div>
  );
}
