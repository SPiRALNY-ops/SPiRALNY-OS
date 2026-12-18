"use client";

import { todayIn } from "@/lib/analytics/range";
import { dayInWords, timeOfDay } from "@/lib/leads/format";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { CalendarClock, FileText, IdCard, Mail, MessageSquareText, Send, X } from "lucide-react";
import { toast } from "sonner";
import { sendMessage } from "@/app/(os)/leads/message-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { momentIn, nextMorning } from "@/lib/leads/moment";
import { merge, MERGE_FIELDS } from "@/lib/messaging/render";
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
 * templates, their details and scheduling. Says up front when it can't send (opted out, no number,
 * sending switched off) instead of failing after. A half-written message is kept on this device.
 * Writing to one person, "Insert" and templates put in their actual details ("Dorothy"), never a
 * {{field}} code; a new email to someone who wrote starts as "Re:" of their newest email.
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
  const draft = useMemo(() => parseDraft(raw), [raw]);
  // Untouched, a new email's subject is "Re:" of their newest email (still editable).
  const [subjectTouched, setSubjectTouched] = useState(false);
  const subject = !subjectTouched && !draft.subject && channel === "email" ? (info.suggestedSubject ?? "") : draft.subject;
  const body = draft.body;
  const setBody = (next: string | ((b: string) => string)) =>
    writeDraft(key, { subject: draft.subject, body: typeof next === "function" ? next(body) : next });
  const setSubject = (v: string) => {
    setMissing(null);
    setSubjectTouched(true);
    writeDraft(key, { subject: v, body });
  };
  /** A template's words with this lead's details filled in (left as written if one is blank). */
  const filled = (text: string) => {
    const r = merge(text, info.merge);
    return r.ok ? r.text : text;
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

  // While someone is writing here (the box has the focus and words), the page's auto-refresh waits.
  // Not merely while a draft exists: one left from yesterday would stop new replies showing for good.
  const [writing, setWriting] = useState(false);
  useEffect(() => (writing && (body || draft.subject) ? holdRefresh() : undefined), [writing, body, draft.subject]);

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
    // The box empties at once, so words typed while it sends are the next message's (never erased
    // when it comes back); if it didn't go, the words come back, with anything typed since after them.
    const sent = { subject: draft.subject, body: draft.body };
    const words = { subject, body };
    writeDraft(key, { subject: "", body: "" });
    const giveBack = () => {
      const now = parseDraft(readDraftRaw(key));
      writeDraft(key, { subject: now.subject || sent.subject, body: [sent.body, now.body].filter(Boolean).join("\n\n") });
    };
    run(
      () =>
        sendMessage({
          id: info.personId,
          channel,
          // A reply's subject is "Re: …" of the thread (the field is hidden): a subject typed before a reply came in never goes.
          subject: channel === "email" && !reply ? words.subject : null,
          body: designed ? "" : words.body,
          templateId: template?.id ?? null,
          replyToId: reply?.id ?? null,
          sendAt: at ? at.toISOString() : null,
          sendDuringQuietHours: Boolean(opts.anyway),
        }).catch((error: unknown) => {
          giveBack();
          throw error;
        }),
      {
        onOk: (r) => {
          reportSend(r, channel, label);
          setSubjectTouched(false);
          setTemplate(null);
          setSendAt(null);
          setQuiet(null);
        },
        onError: (r) => {
          giveBack();
          if (r.code === "quiet" && "quietUntil" in r && r.quietUntil) setQuiet({ error: r.error, until: r.quietUntil, label: r.quietLabel ?? "the morning" });
          else toast.error(r.error);
        },
      },
    );
  }

  function pickTemplate(t: ComposerTemplate) {
    const before = { subject: draft.subject, body, template };
    setTemplate(t);
    if (channel === "email" && t.subject && !reply) setSubjectTouched(true);
    writeDraft(key, {
      subject: channel === "email" && t.subject && !reply ? filled(t.subject) : draft.subject,
      body: t.format === "text" ? filled(t.body) : body,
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

  /** Their (or your) detail, as words: e.g. "Dorothy" for their first name. */
  function insertField(field: string) {
    const el = bodyRef.current;
    const r = merge(`{{${field}}}`, info.merge);
    if (!r.ok) return;
    const token = r.text;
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
  // Said plainly above the words when it isn't live (nothing at all when it is).
  // (In full from `sm`; a phone's one line says it shorter.)
  const modeNote =
    ch.mode === "live"
      ? null
      : ch.mode === "outbox"
        ? { full: `${NOUN[channel].label}s are switched off, so this is kept here, not sent.`, short: `${NOUN[channel].label}s are off: kept here, not sent.` }
        : { full: `Test mode: only the team and the test list get ${NOUN[channel].many}; this is kept here, not sent.`, short: `Test mode: only the test list gets ${NOUN[channel].many}.` };
  // At rest (nobody writing, no draft) the reply box is small, so the conversation keeps the screen:
  // the subject waits until it's in use, and on a phone so do Text/Email, the tools and Send (the
  // header's Text and Email buttons open it in either).
  const inUse = writing || Boolean(body.trim() || draft.subject.trim() || template || sendAt || missing || quiet);
  const fieldValues = MERGE_FIELDS.map((f) => {
    const r = merge(`{{${f.key}}}`, info.merge);
    return { ...f, value: r.ok ? r.text : null };
  });

  return (
    <form
      ref={formRef}
      aria-label={`Write to ${name}`}
      onFocus={() => setWriting(true)}
      onBlur={(e) => {
        const to = e.relatedTarget as Element | null;
        // Into one of its own menus (Templates, Insert, Send later: drawn outside the form) is still writing here.
        if (!e.currentTarget.contains(to) && !to?.closest?.("[data-radix-popper-content-wrapper]")) setWriting(false);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        trySend();
      }}
      className="@container flex flex-col gap-2"
    >
      {blocked ? (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm">
          {blocked}
        </p>
      ) : (
        <>
          {modeNote && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
              <span className="max-sm:hidden">{modeNote.full}</span>
              <span className="sm:hidden">{modeNote.short}</span>
            </p>
          )}
          {channel === "email" &&
            (reply ? (
              <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-sm", !inUse && "hidden")}>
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
              <div className={cn("flex items-center gap-2", !inUse && "hidden")}>
                <label htmlFor={`subject-${info.personId}`} className="sr-only">
                  Subject
                </label>
                <Input
                  ref={subjectRef}
                  id={`subject-${info.personId}`}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter moves on to the words (a lone Enter would submit the form and send it).
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (e.metaKey || e.ctrlKey) trySend();
                    else bodyRef.current?.focus();
                  }}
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
                aria-describedby={channel === "email" && info.signature ? `sig-${info.personId}` : undefined}
                // One line until it's in use, so the conversation keeps the screen; then room for a few
                // lines (more for an email on a laptop). It grows with the words up to about a quarter
                // of the window (on the team's 1470×745 MacBook, the conversation keeps most of it), then scrolls.
                className={cn(
                  "max-h-[min(16rem,25svh)] min-h-10 resize-none py-2 field-sizing-content focus:min-h-20",
                  channel === "email" && "lg:focus:min-h-28",
                )}
              />
              {channel === "email" && (
                <p id={`sig-${info.personId}`} className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted-foreground max-lg:hidden">
                  {info.signature ? (
                    <>
                      <span className="shrink-0">Signed</span>
                      <span className="min-w-0 truncate">{info.signature.replace(/\s*\n\s*/g, ", ")}</span>
                    </>
                  ) : (
                    <span>No signature yet</span>
                  )}
                  <Link href="/settings/you" className="shrink-0 font-semibold underline underline-offset-4 hover:text-foreground">
                    {info.signature ? "Change" : "Add one"}
                  </Link>
                </p>
              )}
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
        // One row: how it goes and to whom on the left; the tools and Send on the right. "To …" gives
        // way first (it takes no room when the row decides where to wrap, and goes when the box is too
        // narrow to show more than a letter or two of it), then Text/Email keep only their icons, so the
        // row stays one beside a wide sidebar at 1024–1279.
        <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1.5", !inUse && !blocked && "max-sm:hidden")}>
          <Segmented
            label="Send as"
            size="sm"
            value={channel}
            onChange={setChannel}
            options={(["sms", "email"] as const).map((c) => {
              const Icon = c === "email" ? Mail : MessageSquareText;
              return {
                key: c,
                label: (
                  <>
                    <Icon aria-hidden className="size-3.5" />
                    <span className="sm:@max-[22rem]:sr-only">{NOUN[c].label}</span>
                  </>
                ),
              };
            })}
          />
          {/* On a phone the address is in About: Text/Email, the tools and Send keep one row. */}
          {ch.address && !blocked && <p className="max-w-60 min-w-0 flex-1 basis-0 truncate text-xs text-muted-foreground max-sm:hidden @max-[28rem]:hidden">To {ch.address}</p>}
          {!blocked && (
            <div className="ml-auto flex items-center gap-1 max-sm:gap-0.5">
              <Popover>
                <PopoverTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" aria-label="Templates" title="Templates" className="size-8 max-sm:size-7">
                    <FileText aria-hidden />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" collisionPadding={8} className="max-h-80 w-72 overflow-y-auto p-1.5">
                  <p className="px-2.5 pt-1.5 pb-1 text-xs font-semibold">{NOUN[channel].label} templates</p>
                  {templates.length === 0 ? (
                    <p className="px-2.5 pb-2 text-sm text-muted-foreground">
                      None yet. Marcel or OpsLabs add them in{" "}
                      <Link href="/settings/templates" className="font-semibold text-foreground underline underline-offset-4">
                        Settings, Templates
                      </Link>
                      .
                    </p>
                  ) : (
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
                  )}
                </PopoverContent>
              </Popover>
              {!designed && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" aria-label="Insert their details" title="Insert their details" className="size-8 max-sm:size-7">
                      <IdCard aria-hidden />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" collisionPadding={8} className="w-72 p-1.5">
                    <p className="px-2.5 pt-1.5 pb-1 text-xs font-semibold">Insert</p>
                    <ul className="flex flex-col">
                      {fieldValues.map((f) => (
                        <li key={f.key}>
                          <button
                            type="button"
                            disabled={f.value === null}
                            onClick={() => insertField(f.key)}
                            className="flex w-full items-baseline justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:hover:bg-transparent"
                          >
                            <span className="shrink-0">{f.label}</span>
                            <span className="min-w-0 truncate text-xs text-muted-foreground">{f.value ?? "Not known"}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </PopoverContent>
                </Popover>
              )}
              {channel === "sms" && body && (
                <span className="px-1 text-xs text-muted-foreground tabular" aria-live="polite">
                  {/* As the builder says it ("161 characters, 2 texts"); the word folds away on a phone's narrow row. */}
                  {segments.length}
                  <span className="max-sm:sr-only"> characters</span>
                  {segments.texts > 1 ? `, ${segments.texts} texts` : <span className="sr-only">, 1 text</span>}
                </span>
              )}
              <SchedulePicker sendAt={sendAt} onChange={setSendAt} timeZone={info.timeZone} />
              <Button
                type="submit"
                size="sm"
                disabled={pending || !hasWords}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                title="Send (⌘ or Ctrl + Enter)"
                className="h-8 px-3.5"
              >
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
        <Button type="button" variant="ghost" size="icon" aria-label={sendAt ? "Change when it goes out" : "Send later"} title="Send later" aria-pressed={Boolean(sendAt)} className="size-8 max-sm:size-7">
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
        {/* What was chosen, in words (the field shows the browser's own date order). */}
        {/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(custom) && (
          <p className="-mt-1 text-xs text-muted-foreground">
            {dayInWords(custom.slice(0, 10), todayIn(timeZone))}, {timeOfDay(custom.slice(11, 16))}, New York time
          </p>
        )}
        <Button type="button" size="sm" onClick={apply} disabled={!custom}>
          Use this time
        </Button>
      </PopoverContent>
    </Popover>
  );
}
