"use client";

import { useState } from "react";
import { AlertCircle, Ban, Bot, Check, CheckCheck, ChevronDown, Clock, Mail, MessageSquareText, Paperclip, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import { toast } from "sonner";
import { cancelMessage, resendMessage } from "@/app/(os)/leads/message-actions";
import { callLabel } from "@/lib/messaging/conversation-format";
import type { Channel } from "@/lib/messaging/types";
import type { ConversationMessage, StatusTone } from "@/lib/messaging/view";
import { cn } from "@/lib/utils";
import { useLeadAction } from "../use-lead-action";
import { EmailFrame } from "./email-frame";
import { reportSend } from "./report-send";

const STATUS_ICON: Record<StatusTone, typeof Check> = { ok: Check, pending: Clock, bad: AlertCircle, muted: Ban };

function StatusLine({ m, why }: { m: ConversationMessage; why?: string }) {
  if (m.direction === "in" || !m.statusLabel) return null;
  const Icon = m.status === "delivered" ? CheckCheck : STATUS_ICON[m.tone];
  return (
    <span title={why} className={cn("inline-flex items-center gap-1", m.tone === "bad" ? "font-semibold text-bad" : "text-muted-foreground")}>
      <Icon aria-hidden className="size-3.5" />
      {m.statusLabel}
      {why && <span className="sr-only">: {why}</span>}
    </span>
  );
}

/** "Sending texts is switched off, so nothing was sent.": said once in the composer, so here only on hover. */
const switchedOff = (m: ConversationMessage) => m.status === "held" && /^Sending (texts|email) is switched off/.test(m.note ?? "");

const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1024))} KB` : "");

/**
 * One email or text in the conversation. Theirs on the left, the team's on the right; texts as
 * bubbles, emails as cards with the subject and "Show the full email". A message that didn't go
 * out says why, with "Send again" when that makes sense, and a scheduled one can be canceled.
 */
export function MessageItem({ m }: { m: ConversationMessage }) {
  const mine = m.direction === "out";
  const notSent = m.status === "held" || m.status === "canceled";
  const [full, setFull] = useState(false);
  // An automated email (a drip, a reminder) shows its first lines; the rest opens on request.
  const long = m.automated && m.channel === "email" && !m.hasFullEmail && (m.text.length > 280 || m.text.split("\n").length > 4);
  const [all, setAll] = useState(false);
  // An unconfirmed message may have gone out: "Send again" asks first, in place.
  const [confirming, setConfirming] = useState(false);
  const { pending, run } = useLeadAction();
  const ChannelIcon = m.channel === "email" ? Mail : m.channel === "call" ? Phone : MessageSquareText;
  const channelName = m.channel === "email" ? "Email" : m.channel === "call" ? "Call" : "Text";

  const resend = () => {
    if (m.status === "unknown" && !confirming) return setConfirming(true);
    setConfirming(false);
    run(() => resendMessage({ messageId: m.id }), { onOk: (r) => reportSend(r, m.channel as Channel) });
  };
  const missed = m.channel === "call" && m.call?.result !== "answered" && m.call?.result !== null && m.call?.result !== undefined;
  const CallIcon = missed ? PhoneMissed : m.direction === "in" ? PhoneIncoming : PhoneOutgoing;
  const cancel = () => run(() => cancelMessage({ messageId: m.id }), { onOk: () => toast("Canceled. It won't be sent.") });

  return (
    <li className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}>
      {m.channel === "call" ? (
        <p className={cn("inline-flex max-w-[90%] items-center gap-2 rounded-full border bg-card px-3.5 py-1.5 text-sm", missed && "border-dashed")}>
          <CallIcon aria-hidden className={cn("size-4 shrink-0", missed ? "text-muted-foreground" : "text-foreground")} />
          <span className="font-semibold">{callLabel(m)}</span>
        </p>
      ) : m.isAutoReply ? (
        <p className="max-w-[90%] rounded-xl border border-dashed px-3 py-2 text-sm text-muted-foreground">
          <span className="font-semibold">Automatic reply</span>
          {m.subject ? `: ${m.subject}` : ""}
        </p>
      ) : m.channel === "sms" ? (
        <div
          className={cn(
            "max-w-[85%] rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap",
            mine ? "rounded-br-md" : "rounded-bl-md bg-muted",
            mine && (notSent ? "border border-dashed bg-card text-foreground" : "bg-primary text-primary-foreground"),
          )}
        >
          {m.text || <span className="italic">A picture</span>}
        </div>
      ) : (
        <div className={cn("w-full max-w-[92%] rounded-xl border p-3.5 text-sm", mine ? "bg-secondary" : "bg-card", notSent && "border-dashed")}>
          {m.subject && <p className="mb-1.5 font-semibold break-words">{m.subject}</p>}
          <p className={cn("break-words whitespace-pre-wrap", long && !all && "line-clamp-4")}>{m.text}</p>
          {long && (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll((v) => !v)}
              className="mt-1 inline-flex min-h-6 items-center text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {all ? "Show less" : "Show all"}
            </button>
          )}
          {m.hasFullEmail && (
            <div className="mt-2">
              <button
                type="button"
                aria-expanded={full}
                onClick={() => setFull((v) => !v)}
                className="inline-flex min-h-6 items-center text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {full ? "Hide the full email" : "Show the full email"}
              </button>
              {full && (
                <div className="mt-2">
                  <EmailFrame messageId={m.id} subject={m.subject} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {m.attachments.length > 0 && (
        <ul className={cn("flex max-w-[92%] flex-wrap gap-1.5", mine && "justify-end")}>
          {m.attachments.map((a) =>
            a.contentType.startsWith("audio/") ? (
              <li key={a.id} className="w-full max-w-sm">
                {/* A call's recording plays in place. */}
                <audio controls preload="none" src={`/api/leads/messages/${m.id}/attachments/${a.id}`} className="h-10 w-full" aria-label={a.filename}>
                  <a href={`/api/leads/messages/${m.id}/attachments/${a.id}`}>{a.filename}</a>
                </audio>
              </li>
            ) : (
            <li key={a.id}>
              <a
                href={`/api/leads/messages/${m.id}/attachments/${a.id}`}
                className="inline-flex max-w-64 items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Paperclip aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{a.filename}</span>
                {kb(a.size) && <span className="shrink-0 font-normal text-muted-foreground">{kb(a.size)}</span>}
              </a>
            </li>
            ),
          )}
        </ul>
      )}

      <p className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-1 text-xs text-muted-foreground", mine && "justify-end")}>
        <span className="inline-flex items-center gap-1">
          <ChannelIcon aria-hidden className="size-3.5" />
          <span className="sr-only">{channelName} </span>
          {m.unread && <span aria-label="New" className="size-2 rounded-full bg-brand" />}
          <span>
            {m.who}
            {m.via === "gmail" ? " (in Gmail)" : m.via === "highlevel" && m.who !== "HighLevel" ? " (in HighLevel)" : ""}, <span className="sr-only">{m.day}, </span>
            {m.time}
          </span>
        </span>
        {m.channel !== "call" && <StatusLine m={m} why={switchedOff(m) ? (m.note ?? undefined) : undefined} />}
      </p>

      {((m.note && !switchedOff(m)) || m.canResend || m.canCancel) && (
        <div className={cn("flex max-w-[92%] flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs", mine && "justify-end text-right")}>
          {m.note && !switchedOff(m) && <span className={m.tone === "bad" ? "text-bad" : "text-muted-foreground"}>{m.note}</span>}
          {m.canResend && !confirming && (
            <button type="button" disabled={pending} onClick={resend} className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60">
              Send again
            </button>
          )}
          {confirming && (
            <span role="group" aria-label="It may already have gone out" className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-foreground">It may already have gone out.</span>
              <button type="button" disabled={pending} onClick={resend} className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
                Send it again anyway
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="inline-flex min-h-6 items-center underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
                Don&apos;t
              </button>
            </span>
          )}
          {m.canCancel && (
            <button type="button" disabled={pending} onClick={cancel} className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60">
              Cancel
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Several automated emails or texts in a row (a HighLevel drip, reminders) as one line that opens
 * to show them, so the people writing to each other stay easy to follow.
 */
export function AutomatedRun({ messages }: { messages: ConversationMessage[] }) {
  const [open, setOpen] = useState(false);
  const emails = messages.filter((m) => m.channel === "email").length;
  const what = emails === messages.length ? "automated emails" : emails === 0 ? "automated texts" : "automated messages";
  const fromHl = messages.every((m) => m.via === "highlevel");
  const first = messages[0].when;
  const last = messages.at(-1)!.when;
  return (
    <li className="flex flex-col items-end gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-8 max-w-[92%] items-center gap-2 rounded-full border border-dashed bg-card px-3.5 py-1 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Bot aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span>
          <span className="font-semibold">
            {messages.length} {what}
          </span>
          <span className="text-muted-foreground">
            {fromHl ? " from HighLevel" : ""}, {first} to {last}
          </span>
        </span>
        <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      {open && (
        <ol aria-label={`${messages.length} ${what}`} className="flex w-full flex-col gap-4">
          {messages.map((m) => (
            <MessageItem key={m.id} m={m} />
          ))}
        </ol>
      )}
    </li>
  );
}
