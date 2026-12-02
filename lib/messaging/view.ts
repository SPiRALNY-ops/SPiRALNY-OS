/**
 * What the conversation panel, the composer and the Inbox show (server and browser).
 */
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
  templates: ComposerTemplate[];
  signature: string | null;
  timeZone: string;
};

export type Conversation = { messages: ConversationMessage[]; unread: number; composer: ComposerInfo };

export type InboxRow = {
  personId: string;
  name: string;
  initials: string;
  channel: Channel;
  direction: "in" | "out";
  snippet: string;
  at: string;
  /** "3:05 PM", "Yesterday", "Mon", "Nov 28". */
  when: string;
  unread: number;
  needsReply: boolean;
  done: boolean;
  assigned: { id: string; name: string } | null;
  stage: string;
};

export type InboxFilter = "open" | "unread" | "all" | "done";
export const INBOX_FILTERS: { key: InboxFilter; label: string }[] = [
  { key: "open", label: "Needs reply" },
  { key: "unread", label: "Unread" },
  { key: "all", label: "All" },
  { key: "done", label: "Done" },
];
