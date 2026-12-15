/**
 * The two ways a message leaves Spiral OS (Gmail as info@, Twilio), behind one small interface the
 * send pipeline uses, so tests can swap in fakes that fail at exactly the wrong moment.
 *
 * What a failure means decides whether a message may ever be tried again:
 *  - rejected: the provider refused it, so nothing was sent (a bad address, an opted-out number);
 *  - retry: nothing was sent and trying later may work (rate limits, Google access not set up yet);
 *  - ambiguous: it may or may not have gone (a timeout, a server error). Never sent again on its
 *    own: the reconciler asks the provider whether it went, and a person decides if it can't tell.
 */
import { HttpError, type Fetch } from "@/lib/sources/http";
import { DelegationError, type TokenSource } from "@/lib/sources/google-service-account";
import type { Mailbox } from "@/lib/sources/gmail-workspace";
import { buildMime, toRaw, type Address, type MimeAttachment } from "@/lib/sources/mime";
import { messagesTo, PERMANENT_SMS_ERRORS, sendSms, type TwilioConfig } from "@/lib/sources/twilio";

export type OutgoingEmail = {
  rfcMessageId: string;
  from: Address;
  to: Address;
  subject: string;
  text: string;
  html: string;
  threadKey: string | null;
  inReplyTo: string | null;
  references: string | null;
  /** Where replies go, when not to From (empty: From). */
  replyTo: Address[];
  listUnsubscribe: { url: string; mailto?: string } | null;
  attachments: MimeAttachment[];
};

export type OutgoingSms = { id: string; to: string; body: string };

export type SendOutcome = { providerId: string; threadKey?: string | null; providerStatus?: string | null };

export type FailureKind = "rejected" | "retry" | "ambiguous";

export class SendFailure extends Error {
  constructor(
    message: string,
    readonly kind: FailureKind,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "SendFailure";
  }
}

export interface EmailProvider {
  readonly address: string;
  send(m: OutgoingEmail): Promise<SendOutcome>;
  /** Did a message with this Message-ID go out? (Gmail search: rfc822msgid:) */
  findSent(rfcMessageId: string): Promise<SendOutcome | null>;
}

export interface SmsProvider {
  send(m: OutgoingSms): Promise<SendOutcome>;
  /** Did this text go to `to` after `since`? (Twilio's message list) */
  findSent(m: { to: string; body: string; since: Date }): Promise<SendOutcome | null>;
}

export type Providers = { email: EmailProvider | null; sms: SmsProvider | null };

const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 300);

/** What a Gmail error means for the message. */
export function classifyGmailError(error: unknown): SendFailure {
  if (error instanceof SendFailure) return error;
  if (error instanceof DelegationError) return new SendFailure(error.message, "retry", "delegation");
  if (error instanceof HttpError) {
    if (error.status === 429 || (error.status === 403 && /rate ?limit|quota|limitExceeded/i.test(error.body))) {
      return new SendFailure("Google is limiting how fast info@ can send; it will try again shortly.", "retry", String(error.status));
    }
    if (error.status === 401 || error.status === 403) {
      return new SendFailure(`Google refused the request (HTTP ${error.status}): ${short(error.body)}`, "retry", String(error.status));
    }
    if (error.status >= 400 && error.status < 500) {
      return new SendFailure(`Gmail rejected it (HTTP ${error.status}): ${short(error.body)}`, "rejected", String(error.status));
    }
    return new SendFailure(`Gmail had a problem (HTTP ${error.status}); it may or may not have gone out.`, "ambiguous", String(error.status));
  }
  return new SendFailure(`Gmail didn't answer in time; it may or may not have gone out. (${short(String((error as Error)?.message ?? error))})`, "ambiguous");
}

export function gmailProvider(mailbox: Mailbox, address: string): EmailProvider {
  return {
    address,
    async send(m) {
      const mime = buildMime({
        from: m.from,
        to: m.to,
        subject: m.subject,
        text: m.text,
        html: m.html,
        messageId: m.rfcMessageId,
        inReplyTo: m.inReplyTo,
        references: m.references,
        replyTo: m.replyTo,
        listUnsubscribe: m.listUnsubscribe,
        attachments: m.attachments,
      });
      try {
        const res = await mailbox.send(toRaw(mime), m.threadKey);
        return { providerId: res.id, threadKey: res.threadId };
      } catch (error) {
        throw classifyGmailError(error);
      }
    },
    async findSent(rfcMessageId) {
      const bare = rfcMessageId.replace(/^<|>$/g, "");
      const [hit] = await mailbox.search(`rfc822msgid:${bare}`, 5);
      return hit ? { providerId: hit.id, threadKey: hit.threadId } : null;
    },
  };
}

/** What a Twilio error means for the text. */
export function classifyTwilioError(error: unknown): SendFailure {
  if (error instanceof SendFailure) return error;
  if (error instanceof HttpError) {
    let code: string | null = null;
    let message = "";
    try {
      const body = JSON.parse(error.body) as { code?: number; message?: string };
      code = body.code ? String(body.code) : null;
      message = body.message ?? "";
    } catch {
      // Not JSON: keep the status only.
    }
    if (error.status === 429) return new SendFailure("Twilio is limiting how fast texts go out; it will try again shortly.", "retry", code ?? "429");
    if (error.status === 401 || error.status === 403) {
      return new SendFailure(`Twilio refused the request (HTTP ${error.status}). Check the Twilio key in Settings.`, "retry", code ?? String(error.status));
    }
    if (error.status >= 400 && error.status < 500) {
      const plain = code ? PERMANENT_SMS_ERRORS[code] : undefined;
      return new SendFailure(plain ?? `Twilio rejected it${message ? `: ${short(message)}` : ` (HTTP ${error.status})`}.`, "rejected", code ?? String(error.status));
    }
    return new SendFailure(`Twilio had a problem (HTTP ${error.status}); it may or may not have gone out.`, "ambiguous", code ?? String(error.status));
  }
  return new SendFailure(`Twilio didn't answer in time; it may or may not have gone out. (${short(String((error as Error)?.message ?? error))})`, "ambiguous");
}

export function twilioProvider(fetchFn: Fetch, config: TwilioConfig, statusCallbackBase: string | null): SmsProvider {
  return {
    async send(m) {
      try {
        const statusCallback = statusCallbackBase ? `${statusCallbackBase}?m=${encodeURIComponent(m.id)}` : undefined;
        const res = await sendSms(fetchFn, config, { to: m.to, body: m.body, statusCallback });
        if (res.error_code) throw new SendFailure(PERMANENT_SMS_ERRORS[String(res.error_code)] ?? `Twilio error ${res.error_code}.`, "rejected", String(res.error_code));
        return { providerId: res.sid, providerStatus: res.status };
      } catch (error) {
        throw classifyTwilioError(error);
      }
    },
    async findSent({ to, body, since }) {
      const day = new Date(since.getTime() - 86_400_000).toISOString().slice(0, 10);
      const list = await messagesTo(fetchFn, config, to, day);
      const hit = list.find((x) => x.body === body && new Date(x.date_created).getTime() >= since.getTime() - 120_000);
      return hit ? { providerId: hit.sid, providerStatus: hit.status } : null;
    },
  };
}

export type { TokenSource };
