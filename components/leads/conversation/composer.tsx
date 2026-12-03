"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Braces, CalendarClock, FileText, Mail, MessageSquareText, Send, X } from "lucide-react";
import { toast } from "sonner";
import { sendMessage } from "@/app/(os)/leads/message-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InfoTip } from "@/components/analytics/info-tip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { momentIn, nextMorning } from "@/lib/leads/moment";
import { MERGE_FIELDS } from "@/lib/messaging/render";
import { smsSegments } from "@/lib/messaging/sms";
import type { Channel } from "@/lib/messaging/types";
import type { ComposerInfo, ComposerTemplate } from "@/lib/messaging/view";
import { zonedInstant } from "@/lib/time";
import { cn } from "@/lib/utils";
import { holdRefresh, useLeadAction } from "../use-lead-action";
import { onCompose } from "./compose-bus";
import { draftKey, parseDraft, readDraftRaw, subscribeDrafts, writeDraft } from "./draft-store";
import { reportSend } from "./report-send";

const NOUN: Record<Channel, { one: string; many: string; label: string }> = {
  email: { one: "email", many: "emails", label: "Email" },
  sms: { one: "text", many: "texts", label: "Text" },
};

/**
 * Writing to a lead from Spiral OS, as a text or an email (sent from info@spiralny.com), with
 * templates, merge fields and scheduling. Says up front when it can't send (opted out, no number,
 * sending switched off) instead of failing after. A half-written message is kept on this device.
 */
export function Composer({ info, defaultChannel }: { info: ComposerInfo; defaultChannel: Channel }) {
  const [channel, setChannelState] = useState<Channel>(defaultChannel);
  const [replying, setReplying] = useState(Boolean(info.reply));
  const [template, setTemplate] = useState<ComposerTemplate | null>(null);
  const [sendAt, setSendAt] = useState<Date | null>(null);
  const [quiet, setQuiet] = useState<{ error: string; until: string; label: string } | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const { pending, run } = useLeadAction();

  // The words live in the draft store (this lead, this channel), so they're never lost.
  const key = draftKey(info.personId, channel);
  const raw = useSyncExternalStore(subscribeDrafts, () => readDraftRaw(key), () => "");
  const { subject, body } = useMemo(() => parseDraft(raw), [raw]);
  const setBody = (next: string | ((b: string) => string)) =>
    writeDraft(key, { subject, body: typeof next === "function" ? next(body) : next });
  const setSubject = (v: string) => {
    setMissing(null);
    writeDraft(key, { subject: v, body });
  };
  const setChannel = (c: Channel) => {
    setChannelState(c);
    setTemplate(null);
    setQuiet(null);
    setMissing(null);
  };

  const ch = info[channel];
  const blocked = ch.blocked ?? (info.paused ? "Sending is paused in Settings." : null);
  const designed = template?.format === "html" ? template : null;
  const reply = channel === "email" && replying ? info.reply : null;

  // While there are unsent words, the page's auto-refresh waits.
  useEffect(() => (body || subject ? holdRefresh() : undefined), [body, subject]);

  // The record's Text and Email buttons open the composer here.
  useEffect(
    () =>
      onCompose(info.personId, (c) => {
        setChannel(c);
        // After the page has switched to the conversation (phones), bring the composer into view.
        setTimeout(() => {
          formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          bodyRef.current?.focus({ preventScroll: true });
        }, 60);
      }),
    [info.personId],
  );

  const segments = useMemo(() => smsSegments(body), [body]);

  function send(opts: { at?: Date | null; anyway?: boolean } = {}) {
    const at = opts.at === undefined ? sendAt : opts.at;
    const label = at ? momentIn(at, info.timeZone, new Date()) : undefined;
    run(
      () =>
        sendMessage({
          id: info.personId,
          channel,
          subject: channel === "email" ? subject : null,
          body: designed ? "" : body,
          templateId: template?.id ?? null,
          replyToId: reply?.id ?? null,
          sendAt: at ? at.toISOString() : null,
          sendDuringQuietHours: Boolean(opts.anyway),
        }),
      {
        onOk: (r) => {
          reportSend(r, channel, label);
          writeDraft(key, { subject: "", body: "" });
          setTemplate(null);
          setSendAt(null);
          setQuiet(null);
        },
        onError: (r) => {
          if (r.code === "quiet" && "quietUntil" in r && r.quietUntil) setQuiet({ error: r.error, until: r.quietUntil, label: r.quietLabel ?? "the morning" });
          else toast.error(r.error);
        },
      },
    );
  }

  function pickTemplate(t: ComposerTemplate) {
    const before = { subject, body, template };
    setTemplate(t);
    writeDraft(key, {
      subject: channel === "email" && t.subject && !reply ? t.subject : subject,
      body: t.format === "text" ? t.body : body,
    });
    if (before.body.trim() || before.subject.trim()) {
      toast(`Used “${t.name}”`, {
        action: {
          label: "Undo",
          onClick: () => {
            writeDraft(key, { subject: before.subject, body: before.body });
            setTemplate(before.template);
          },
        },
      });
    }
    setTimeout(() => bodyRef.current?.focus(), 0);
  }

  function insertField(field: string) {
    const el = bodyRef.current;
    const token = `{{${field}}}`;
    if (!el) return setBody((b) => b + token);
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    setBody(body.slice(0, start) + token + body.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const templates = info.templates.filter((t) => t.channel === channel);
  const hasWords = designed ? true : body.trim().length > 0;
  const needsSubject = channel === "email" && !reply && !subject.trim();
  const canSend = !blocked && !pending && hasWords && !needsSubject;
  const name = info.firstName ?? "them";
  // Send stays pressable once there are words: what's still missing is said, never a silent grey button.
  const trySend = () => {
    if (needsSubject) {
      setMissing("Add a subject first.");
      subjectRef.current?.focus();
      return;
    }
    if (canSend) send();
  };
  const modeNote =
    ch.mode === "live"
      ? null
      : ch.mode === "outbox"
        ? {
            badge: "Not sending",
            tip: `${NOUN[channel].label}s are switched off in Settings, Sending: what you send is kept here, marked “Not sent”, and nothing leaves Spiral OS.`,
          }
        : { badge: "Test mode", tip: `Only the team and Settings' test list get ${NOUN[channel].many}; anyone else's is kept here, marked “Not sent”.` };

  return (
    <form
      ref={formRef}
      aria-label={`Write to ${name}`}
      onSubmit={(e) => {
        e.preventDefault();
        trySend();
      }}
      className="flex flex-col gap-2"
    >
      {blocked ? (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm">
          {blocked}
        </p>
      ) : (
        <>
          {channel === "email" &&
            (reply ? (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="text-muted-foreground">Replying to</span>
                <span className="min-w-0 truncate font-semibold">{reply.subject}</span>
                <button
                  type="button"
                  onClick={() => setReplying(false)}
                  className="inline-flex min-h-6 items-center text-xs font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  New email instead
                </button>
              </p>
            ) : (
              <div className="flex items-center gap-2">
                <label htmlFor={`subject-${info.personId}`} className="sr-only">
                  Subject
                </label>
                <Input
                  ref={subjectRef}
                  id={`subject-${info.personId}`}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject"
                  maxLength={200}
                  aria-invalid={missing ? true : undefined}
                  aria-describedby={missing ? `missing-${info.personId}` : undefined}
                  className="h-9"
                />
                {info.reply && (
                  <button
                    type="button"
                    onClick={() => setReplying(true)}
                    className="inline-flex min-h-6 shrink-0 items-center text-xs font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    Reply instead
                  </button>
                )}
              </div>
            ))}

          {designed ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="font-semibold">{designed.name}</span>
                <span className="block text-xs text-muted-foreground">A designed email, sent as it is.</span>
              </span>
              <button
                type="button"
                aria-label={`Don't use ${designed.name}`}
                onClick={() => setTemplate(null)}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
          ) : (
            <>
              <label htmlFor={`body-${info.personId}`} className="sr-only">
                {channel === "email" ? "Email" : "Text"} to {name}
              </label>
              <Textarea
                id={`body-${info.personId}`}
                ref={bodyRef}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    trySend();
                  }
                }}
                rows={1}
                maxLength={channel === "sms" ? 1600 : 20000}
                placeholder={channel === "email" ? `Write an email to ${name}…` : `Write a text to ${name}…`}
                // One line until it's in use, then room to write; it grows with the words.
                className="max-h-64 min-h-10 resize-none py-2 field-sizing-content focus:min-h-20"
              />
            </>
          )}
        </>
      )}

      {quiet && !blocked ? (
        <div role="group" aria-label="Quiet hours" className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
          <p className="font-semibold">{quiet.error}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={pending} onClick={() => send({ at: new Date(quiet.until) })}>
              Send at {quiet.label}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => send({ anyway: true })}>
              Send now anyway
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setQuiet(null)}>
              Not now
            </Button>
          </div>
        </div>
      ) : (
        // One row: how it goes and to whom on the left; the tools and Send on the right.
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <div role="group" aria-label="Send as" className="inline-flex shrink-0 rounded-full bg-muted p-0.5">
            {(["sms", "email"] as const).map((c) => {
              const Icon = c === "email" ? Mail : MessageSquareText;
              const on = channel === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setChannel(c)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                    on ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden className="size-3.5" />
                  {NOUN[c].label}
                </button>
              );
            })}
          </div>
          {ch.address && !blocked && <p className="max-w-60 min-w-0 truncate text-xs text-muted-foreground">To {ch.address}</p>}
          {modeNote && !blocked && (
            <span className="inline-flex shrink-0 items-center text-xs font-semibold text-muted-foreground">
              {modeNote.badge}
              <InfoTip label={`About “${modeNote.badge}”`}>{modeNote.tip}</InfoTip>
            </span>
          )}
          {!blocked && (
            <div className="ml-auto flex items-center gap-1">
              {templates.length > 0 && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" aria-label="Templates" title="Templates" className="size-8">
                      <FileText aria-hidden />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="max-h-80 w-72 overflow-y-auto p-1.5">
                    <p className="px-2.5 pt-1.5 pb-1 text-xs font-semibold">Templates</p>
                    <ul className="flex flex-col">
                      {templates.map((t) => (
                        <li key={t.id}>
                          <button
                            type="button"
                            onClick={() => pickTemplate(t)}
                            className="flex w-full flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            <span className="text-sm font-semibold">{t.name}</span>
                            <span className="line-clamp-1 text-xs text-muted-foreground">{t.format === "html" ? "Designed email" : t.body.slice(0, 90)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </PopoverContent>
                </Popover>
              )}
              {!designed && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" aria-label="Insert a field" title="Insert a field" className="size-8">
                      <Braces aria-hidden />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-64 p-1.5">
                    <p className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">Filled in for each lead when it&apos;s sent.</p>
                    <ul className="flex flex-col">
                      {MERGE_FIELDS.map((f) => (
                        <li key={f.key}>
                          <button
                            type="button"
                            onClick={() => insertField(f.key)}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            {f.label}
                            <code className="text-xs text-muted-foreground">{`{{${f.key}}}`}</code>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </PopoverContent>
                </Popover>
              )}
              {channel === "sms" && body && (
                <span className="px-1 text-xs text-muted-foreground tabular" aria-live="polite">
                  {segments.length}
                  <span className="sr-only"> characters</span>
                  {segments.texts > 1 ? `, ${segments.texts} texts` : <span className="sr-only">, 1 text</span>}
                </span>
              )}
              <SchedulePicker sendAt={sendAt} onChange={setSendAt} timeZone={info.timeZone} />
              <Button type="submit" size="sm" disabled={pending || !hasWords} aria-keyshortcuts="Control+Enter Meta+Enter" className="h-8 px-3.5">
                <Send aria-hidden />
                {pending ? "Sending…" : sendAt ? "Schedule" : "Send"}
              </Button>
            </div>
          )}
        </div>
      )}
      {missing && !blocked && (
        <p id={`missing-${info.personId}`} role="alert" className="text-xs font-semibold text-bad">
          {missing}
        </p>
      )}
      {sendAt && !quiet && !blocked && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <CalendarClock aria-hidden className="size-3.5" />
          Goes out {momentIn(sendAt, info.timeZone, new Date())}, New York time.
          <button
            type="button"
            onClick={() => setSendAt(null)}
            className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            Send now instead
          </button>
        </p>
      )}
    </form>
  );
}

/** "Send later": tomorrow morning in one tap, or any day and time (New York time). */
function SchedulePicker({ sendAt, onChange, timeZone }: { sendAt: Date | null; onChange: (d: Date | null) => void; timeZone: string }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const morning = nextMorning(new Date(), timeZone);
  const apply = () => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(custom);
    if (!m) return toast.error("Pick a day and a time.");
    const at = zonedInstant(m[1], Number(m[2]), Number(m[3]), timeZone);
    if (at.getTime() < Date.now() + 60_000) return toast.error("Pick a time at least a minute from now.");
    onChange(at);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={sendAt ? "Change when it goes out" : "Send later"} title="Send later" aria-pressed={Boolean(sendAt)} className="size-8">
          <CalendarClock aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <p className="text-sm font-semibold">Send later</p>
        <Button
          type="button"
          variant="outline"
          className="justify-start"
          onClick={() => {
            onChange(morning);
            setOpen(false);
          }}
        >
          {momentIn(morning, timeZone, new Date())}
        </Button>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Another day and time (New York time)
          <Input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} className="h-9 text-sm text-foreground" />
        </label>
        <Button type="button" size="sm" onClick={apply} disabled={!custom}>
          Use this time
        </Button>
      </PopoverContent>
    </Popover>
  );
}
