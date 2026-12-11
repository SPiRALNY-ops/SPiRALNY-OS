/** A fake info@ mailbox for the mail-import regressions: deliver() adds a message to the history. */
import type { GmailFullMessage, Mailbox } from "@/lib/sources/gmail-workspace";

export type FakeMail = { id: string; threadId: string; labels: string[]; headers: Record<string, string>; text?: string; html?: string; at?: number };

export function fakeMailbox() {
  const mail = new Map<string, FakeMail>();
  let added: string[] = [];
  let historyId = "100";
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  const toGmail = (m: FakeMail, full: boolean): GmailFullMessage => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labels,
    internalDate: String(m.at ?? Date.now()),
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })),
      parts: full
        ? [
            ...(m.text !== undefined ? [{ mimeType: "text/plain", body: { data: b64(m.text) } }] : []),
            ...(m.html !== undefined ? [{ mimeType: "text/html", body: { data: b64(m.html) } }] : []),
          ]
        : [],
    },
  }) as never;
  const box = {
    deliver(m: FakeMail) {
      mail.set(m.id, m);
      added.push(m.id);
      historyId = String(Number(historyId) + 1);
    },
    async send() {
      throw new Error("not used");
    },
    async profile() {
      return { emailAddress: "info@spiralny.com", historyId };
    },
    async messagesAddedSince() {
      const ids = added;
      added = [];
      return { ids, historyId };
    },
    async search() {
      return [...mail.values()].map((m) => ({ id: m.id, threadId: m.threadId }));
    },
    async metadata(id: string) {
      return toGmail(mail.get(id)!, false);
    },
    async full(id: string) {
      return toGmail(mail.get(id)!, true);
    },
    async attachment() {
      return Buffer.alloc(0);
    },
  };
  return box as unknown as Mailbox & { deliver(m: FakeMail): void };
}
