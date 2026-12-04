/**
 * Regression (a bug fixed in review): one bad email stops the sign-up intake. syncForms reads every email matching
 * subject:"Spiral OS entry" (anyone can send one) newest first, and nothing per message is caught:
 * an email whose text holds a NUL character (or an entity like &#99999999; in an HTML-only body,
 * which makes String.fromCodePoint throw in lib/sources/gmail.ts decodeEntities) throws, the whole
 * check fails, and every real sign-up listed after it (older, not yet read) is never stored. The
 * same email is read again every minute; once the 2-day window passes those sign-ups, they're lost.
 */
import { afterEach, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { Fetch } from "@/lib/sources/http";
import { syncForms } from "@/lib/sync/forms";

let db: Db;
afterEach(async () => db?.close());

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const entry = (name: string, email: string) =>
  `Spiral OS entry\nType: complete\nForm ID: 23785\nForm: 100% commission\nEntry ID: 77\nPage: https://spiralny.com/100-commission-brokerage/\nName: ${name}\nEmail: ${email}\nPhone: 9175550199\nLicense: 10401234567\nPlan: 100% Commission\nAmount: $498.16\n---\n`;

const message = (id: string, from: string, auth: string, mime: string, body: string, at: number) => ({
  id,
  threadId: id,
  internalDate: String(at),
  payload: {
    mimeType: mime,
    headers: [
      { name: "Authentication-Results", value: auth },
      { name: "From", value: from },
      { name: "Subject", value: "Spiral OS entry: complete" },
    ],
    body: { data: b64(body) },
  },
});

async function run(poisonMime: string, poisonBody: string) {
  db = await openPglite();
  await runMigrations(db, { local: true });
  const now = Date.now();
  const messages: Record<string, unknown> = {
    // A sign-up from the website a minute ago, verified as spiralny.com's own mail.
    real: message("real", "SPiRALNY <wordpress@spiralny.com>", "mx.google.com; dkim=pass header.i=@spiralny.com; spf=pass smtp.mailfrom=spiralny.com; dmarc=pass header.from=spiralny.com", "text/plain", entry("Jane Real", "jane@example.com"), now - 60_000),
    // Anyone's email with the same subject, just after it.
    poison: message("poison", "Prankster <x@evil.example>", "mx.google.com; dmarc=pass header.from=evil.example", poisonMime, poisonBody, now - 30_000),
  };
  const fetchFn: Fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/users/me/messages")) return Response.json({ messages: [{ id: "poison" }, { id: "real" }] }); // Gmail lists newest first
    const id = /messages\/([^/?]+)$/.exec(url.pathname)?.[1];
    if (id && messages[id]) return Response.json(messages[id]);
    return new Response("{}", { status: 404 });
  };
  let error: string | null = null;
  try {
    await syncForms({ db, fetch: fetchFn, today: new Date().toISOString().slice(0, 10), config: { timezone: "America/New_York", gmailQuery: 'subject:"Spiral OS entry"', formSenders: ["spiralny.com"] }, googleToken: async () => "token" });
  } catch (e) {
    error = (e as Error).message;
  }
  const people = await db.query<{ email: string; stage: string }>("select email, stage from spiral.people");
  return { error, people };
}

it("a NUL character in someone else's email never keeps a real sign-up out of Leads", async () => {
  const r = await run("text/plain", entry("Pr\u0000ank", "prank@example.com"));
  expect(r).toEqual({ error: null, people: [{ email: "jane@example.com", stage: "signed" }] });
});

it("an out-of-range character reference in an HTML-only email never keeps a real sign-up out of Leads", async () => {
  const r = await run("text/html", `<p>Spiral OS entry</p><p>Form ID: 1</p><p>Name: &#99999999;</p>`);
  expect(r).toEqual({ error: null, people: [{ email: "jane@example.com", stage: "signed" }] });
});
