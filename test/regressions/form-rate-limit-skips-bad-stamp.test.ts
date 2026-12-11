/**
 * The public form route counts a try (`allowTry`) only after the honeypot and the time trap, so a
 * sender whose requests have no page stamp (or fill the honeypot) is never counted, and the check
 * added in round 4 to turn a sender away before the body is read (`overLimit`) never fires for
 * them: every request is read in full, up to 12 MB, however many are sent.
 * Now: every try is counted before a byte of it is read, so a sender over the limit is turned away unread.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";

let db: Db;
vi.mock("@/lib/db", () => ({ getDb: async () => db }));
process.env.APP_ENCRYPTION_KEY = "03".repeat(32);

beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
});
afterEach(async () => db.close());

/** A 1 MB multipart body that notes how much of it was read. */
function upload(ip: string) {
  const boundary = "----spiraltest";
  const head = new TextEncoder().encode(`--${boundary}\r\nContent-Disposition: form-data; name="message"\r\n\r\n`);
  const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  let sent = 0;
  const state = { read: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent === 0) c.enqueue(head);
      if (sent < 16) {
        c.enqueue(chunk);
        state.read += chunk.length;
        sent++;
      } else {
        c.enqueue(tail);
        c.close();
      }
    },
  }, { highWaterMark: 0 }); // nothing is pulled until the route reads it
  const request = new Request("https://os.example.com/api/forms/contact", {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "x-forwarded-for": ip },
    body,
    // @ts-expect-error Node's fetch needs this for a streamed body.
    duplex: "half",
  });
  return { request, state };
}

it("a sender who keeps sending without the page's time is limited like any other", async () => {
  const { POST } = await import("@/app/api/forms/[slug]/route");
  const ctx = { params: Promise.resolve({ slug: "contact" }) } as never;
  const statuses: number[] = [];
  let lastRead = 0;
  for (let i = 0; i < 12; i++) {
    const { request, state } = upload("203.0.113.50");
    const res = await POST(request, ctx);
    statuses.push(res.status);
    lastRead = state.read;
  }
  // The first 5 are counted (and answered "out of date"); the rest are turned away unread and uncounted.
  const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from spiral.form_hits");
  expect({ statuses: statuses.slice(-1), hits: n, lastRead }).toEqual({ statuses: [429], hits: 5, lastRead: 0 });
});
