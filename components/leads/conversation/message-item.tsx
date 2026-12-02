"use client";

import { useState } from "react";
import { AlertCircle, Ban, Check, CheckCheck, Clock, Mail, MessageSquareText, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { cancelMessage, resendMessage } from "@/app/(os)/leads/message-actions";
import type { ConversationMessage, StatusTone } from "@/lib/messaging/view";
import { cn } from "@/lib/utils";
import { useLeadAction } from "../use-lead-action";
import { EmailFrame } from "./email-frame";
import { reportSend } from "./report-send";

const STATUS_ICON: Record<StatusTone, typeof Check> = { ok: Check, pending: Clock, bad: AlertCircle, muted: Ban };

function StatusLine({ m }: { m: ConversationMessage }) {
  if (m.direction === "in" || !m.statusLabel) return null;
  const Icon = m.status === "delivered" ? CheckCheck : STATUS_ICON[m.tone];
  return (
    <span className={cn("inline-flex items-center gap-1", m.tone === "bad" ? "font-semibold text-bad" : "text-muted-foreground")}>
      <Icon aria-hidden className="size-3.5" />
      {m.statusLabel}
    </span>
  );
}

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
  // An unconfirmed message may have gone out: "Send again" asks first, in place.
  const [confirming, setConfirming] = useState(false);
  const { pending, run } = useLeadAction();
  const ChannelIcon = m.channel === "email" ? Mail : MessageSquareText;

  const resend = () => {
    if (m.status === "unknown" && !confirming) return setConfirming(true);
    setConfirming(false);
    run(() => resendMessage({ messageId: m.id }), { onOk: (r) => reportSend(r, m.channel) });
  };
  const cancel = () => run(() => cancelMessage({ messageId: m.id }), { onOk: () => toast("Canceled. It won't be sent.") });

  return (
    <li className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}>
      {m.isAutoReply ? (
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
          <p className="break-words whitespace-pre-wrap">{m.text}</p>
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
          {m.attachments.map((a) => (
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
          ))}
        </ul>
      )}

      <p className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-1 text-xs text-muted-foreground", mine && "justify-end")}>
        <span className="inline-flex items-center gap-1">
          <ChannelIcon aria-hidden className="size-3.5" />
          <span className="sr-only">{m.channel === "email" ? "Email" : "Text"} </span>
          {m.unread && <span aria-label="New" className="size-2 rounded-full bg-brand" />}
          <span>
            {m.who}
            {m.via === "gmail" ? " (in Gmail)" : ""}, {m.when}
          </span>
        </span>
        <StatusLine m={m} />
      </p>

      {(m.note || m.canResend || m.canCancel) && (
        <div className={cn("flex max-w-[92%] flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs", mine && "justify-end text-right")}>
          {m.note && <span className={m.tone === "bad" ? "text-bad" : "text-muted-foreground"}>{m.note}</span>}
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
