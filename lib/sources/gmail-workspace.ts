/**
 * Gmail API v1 for Spiral NY's own mailbox (info@), reached through the service account
 * (google-service-account.ts). Endpoints and fields from the official reference:
 *  - users.messages.send: POST .../users/me/messages/send, body { raw (base64url RFC 2822), threadId }.
 *    A reply joins a thread when threadId is set, In-Reply-To and References follow RFC 2822 and
 *    the Subject matches (https://developers.google.com/workspace/gmail/api/guides/sending).
 *  - users.getProfile: GET .../users/me/profile -> { emailAddress, historyId }.
 *  - users.history.list: GET .../users/me/history?startHistoryId=&historyTypes=messageAdded
 *    -> { history[].id, history[].messagesAdded[].message, nextPageToken, historyId }; a startHistoryId that's
 *    too old answers HTTP 404, and the sync guide says to fall back to a full list.
 *  - users.messages.list (q uses Gmail search, e.g. rfc822msgid:<id>) and users.messages.get
 *    (format=metadata with metadataHeaders, or full).
 *  - users.messages.attachments.get -> { size, data (base64url) }.
 * Sending is never retried here (retries: 0): a retry after a timeout could send twice. The send
 * pipeline decides what a failure means (lib/messaging/providers.ts).
 */
import { HttpError, requestJson, type Fetch } from "./http";
import type { GmailPayload } from "./mime";
import type { TokenSource } from "./google-service-account";

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

/** Scopes the Workspace admin grants the mail service account, and nothing more. */
export const MAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];

export type GmailMessageRef = { id: string; threadId: string };
export type GmailFullMessage = {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  snippet?: string;
  payload?: GmailPayload;
};

/** Headers read when deciding whether a new message matters (format=metadata). */
export const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Subject",
  "Message-ID",
  "In-Reply-To",
  "References",
  "Auto-Submitted",
  "X-Autoreply",
  "X-Autorespond",
  "Precedence",
  "X-Failed-Recipients",
  "Content-Type",
  "List-Id",
  // Gmail's own verdict on who sent it (lib/sources/mail-auth.ts): metadata returns only the headers named.
  "Authentication-Results",
];

export class HistoryExpired extends Error {
  constructor() {
    super("Gmail no longer has history that far back.");
    this.name = "HistoryExpired";
  }
}

export type Mailbox = ReturnType<typeof gmailMailbox>;

export function gmailMailbox(fetchFn: Fetch, tokens: TokenSource) {
  const call = async <T>(path: string, opts: { method?: "GET" | "POST"; json?: unknown; retries?: number } = {}): Promise<T> =>
    requestJson<T>(fetchFn, `${BASE}${path}`, {
      service: "Gmail",
      method: opts.method ?? "GET",
      json: opts.json,
      retries: opts.retries,
      headers: { authorization: `Bearer ${await tokens.token()}` },
    });

  return {
    send(raw: string, threadId?: string | null): Promise<GmailMessageRef> {
      return call<GmailMessageRef>("/messages/send", { method: "POST", json: threadId ? { raw, threadId } : { raw }, retries: 0 });
    },

    profile(): Promise<{ emailAddress: string; historyId: string }> {
      return call("/profile");
    },

    /** Every message added since `startHistoryId` (all pages), and the history id to start from next time. */
    /**
     * Messages added since the marker, and the marker to read from next time. Past `maxPages`, the
     * marker is the last history record read (records after it come next time), never the
     * mailbox's newest: jumping there would skip the pages not read yet.
     */
    async messagesAddedSince(startHistoryId: string, maxPages = 20): Promise<{ ids: string[]; historyId: string }> {
      const ids = new Set<string>();
      let pageToken: string | undefined;
      let historyId = startHistoryId;
      let lastRecord: string | null = null;
      for (let page = 0; page < maxPages; page++) {
        const params = new URLSearchParams({ startHistoryId, historyTypes: "messageAdded", maxResults: "500" });
        if (pageToken) params.set("pageToken", pageToken);
        let res: { history?: { id?: string; messagesAdded?: { message: { id: string } }[] }[]; nextPageToken?: string; historyId?: string };
        try {
          res = await call(`/history?${params}`);
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) throw new HistoryExpired();
          throw error;
        }
        for (const h of res.history ?? []) {
          for (const m of h.messagesAdded ?? []) ids.add(m.message.id);
          if (h.id) lastRecord = h.id;
        }
        if (res.historyId) historyId = res.historyId;
        pageToken = res.nextPageToken;
        if (!pageToken) return { ids: [...ids], historyId };
      }
      return { ids: [...ids], historyId: lastRecord ?? startHistoryId };
    },

    async search(q: string, maxResults = 100): Promise<GmailMessageRef[]> {
      const params = new URLSearchParams({ q, maxResults: String(maxResults), includeSpamTrash: "false" });
      const res = await call<{ messages?: GmailMessageRef[] }>(`/messages?${params}`);
      return res.messages ?? [];
    },

    metadata(id: string): Promise<GmailFullMessage> {
      const params = new URLSearchParams({ format: "metadata" });
      for (const h of METADATA_HEADERS) params.append("metadataHeaders", h);
      return call(`/messages/${encodeURIComponent(id)}?${params}`);
    },

    full(id: string): Promise<GmailFullMessage> {
      return call(`/messages/${encodeURIComponent(id)}?format=full`);
    },

    async attachment(messageId: string, attachmentId: string): Promise<Buffer> {
      const res = await call<{ data?: string }>(
        `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
      );
      return Buffer.from(res.data ?? "", "base64url");
    },
  };
}
