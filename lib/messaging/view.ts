/**
 * What a lead's conversation and its composer show (server and browser).
 */
import type { MergeContext } from "./render";
import type { Channel, MessageStatus, SendMode, SuppressionReason } from "./types";

export type CallState = "ringing" | "calling_you" | "calling_them" | "voicemail" | "ended";

export type StatusTone = "ok" | "pending" | "bad" | "muted";

export type ConversationAttachment = { id: string; filename: string; contentType: string; size: number };

export type CallResult = "answered" | "no_answer" | "busy" | "voicemail" | "failed" | "canceled";

export type ConversationMessage = {
  id: string;
  /** Calls appear too (copied from HighLevel; Twilio Voice later). */
  channel: Channel | "call";
  direction: "in" | "out";
  status: MessageStatus;
  /** "Delivered", "Scheduled for Thu, Dec 3, 9:00 AM", "Not sent"; empty for incoming. */
  statusLabel: string;
  tone: StatusTone;
  /** Why it wasn't sent, didn't arrive, or is waiting, in plain words. */
  note: string | null;
  at: string;
  when: string;
  /** The day it went or came ("Today", "Yesterday", "Thu, Dec 3", "Oct 5, 2025") and the time ("5:35 PM"), for day dividers. */
  day: string;
  time: string;
  /** "You", "Marcel Bellucci", "Spiral OS" (an automation), or the lead's name. */
  who: string;
  /** Where it was written when that wasn't Spiral OS: Gmail itself, or HighLevel (copied over). */
  via: "gmail" | "highlevel" | null;
  /** Sent by an automation or as a newsletter (several in a row fold into one line). */
  automated: boolean;
  /** A call's length and how it went. */
  /** state: where a call through Spiral NY's number is right now (until it has a result). */
  call: { seconds: number | null; result: CallResult | null; state?: CallState | null } | null;
  subject: string | null;
  text: string;
  hasFullEmail: boolean;
  attachments: ConversationAttachment[];
  isAutoReply: boolean;
  unread: boolean;
  canResend: boolean;
  canCancel: boolean;
};

export type ChannelInfo = {
  /** Where it goes: their email, or their number formatted. */
  address: string | null;
  /** Why it can't go there, or null. */
  blocked: string | null;
  optedOut: { reason: SuppressionReason; label: string; since: string } | null;
  mode: SendMode;
  connected: boolean;
};

export type ComposerTemplate = { id: string; name: string; channel: Channel; subject: string | null; body: string; format: "text" | "html" };

export type ComposerInfo = {
  personId: string;
  firstName: string | null;
  email: ChannelInfo;
  sms: ChannelInfo;
  paused: boolean;
  /** Quiet hours for texts right now: when they end, worded ("9:00 AM"). */
  quietUntil: { at: string; label: string } | null;
  quietHours: { start: number; end: number };
  /** The latest email in the conversation, to reply to. */
  reply: { id: string; subject: string } | null;
  /** "Re: <their newest email's subject>", for a new email when there's no thread to reply in. */
  suggestedSubject: string | null;
  templates: ComposerTemplate[];
  signature: string | null;
  /** This lead's and the writer's own values: "Insert" and templates fill them in as words. */
  merge: MergeContext;
  timeZone: string;
};

export type Conversation = { messages: ConversationMessage[]; unread: number; composer: ComposerInfo };
