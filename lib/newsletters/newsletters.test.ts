/**
 * Newsletters on embedded Postgres, end to end with a fake Gmail: who gets one (and who never does),
 * the pace (a few a minute, never into the room kept for replies and automations), every way a
 * person drops out on the way, Stop, a missed time, and that each person is emailed once, with an
 * unsubscribe link and the postal address, as marketing that never counts as the team's contact.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { readConversation } from "@/lib/leads/messaging";
import { dispatch, queueMessage, type DispatchDeps } from "@/lib/messaging/outbox";
import { unsubscribe } from "@/lib/messaging/optout";
import type { EmailProvider, OutgoingEmail } from "@/lib/messaging/providers";
import { DEFAULT_SETTINGS, writeSettings, type MessagingSettings } from "@/lib/messaging/settings";
import { unsubscribeToken } from "@/lib/messaging/unsubscribe";
import { processNewsletters, whyWaiting, type NewsletterDeps } from "./engine";
import { maxAudience, paceLabel, PER_MINUTE, perDay, RESERVE, wordsProblems, type Draft } from "./rules";
import {
  countAudience,
  createNewsletter,
  deleteNewsletter,
  duplicateNewsletter,
  newsletterById,
  recipients,
  saveNewsletter,
  scheduleNewsletter,
  scheduleProblems,
  stopNewsletter,
  unscheduleNewsletter,
  type NewsletterRow,
} from "./store";
import { describe as describeNewsletter, resultLine } from "./words";

const ME = "11111111-1111-4111-8111-111111111111";
const KEY = Buffer.alloc(32, 7);
const APP = "https://os.spiralny.com";
const T0 = new Date("2026-12-14T15:00:00Z");
const ADDRESS = "SPiRALNY, 123 Main St, New York, NY 10001";
const ALL_OPEN = ["new", "contacted", "thinking", "getting_license", "signed"] as const;

let db: Db;
let now: Date;
beforeEach(async () => {
  db = await openPglite();
  await runMigrations(db, { local: true });
  await setSettings({});
  now = T0;
});
afterEach(async () => {
  await db.close();
});

async function setSettings(over: Partial<MessagingSettings>) {
  await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" }, companyAddress: ADDRESS, ...over });
}

async function person(f: { name?: string | null; email?: string | null; stage?: string; origin?: string; removed?: boolean; phone?: string | null } = {}) {
  const [r] = await db.query<{ id: string }>(
    `insert into spiral.people (full_name, email, phone, origin, stage, removed_at, created_at)
     values ($1, $2, $3, $4, $5, $6, now() - make_interval(secs => $7)) returning id`,
    [
      f.name === undefined ? "Jane Doe" : f.name,
      f.email === undefined ? "jane@x.com" : f.email,
      f.phone ?? null,
      f.origin ?? "website",
      f.stage ?? "new",
      f.removed ? new Date().toISOString() : null,
      Math.round(Math.random() * 1000),
    ],
  );
  return r.id;
}

async function tag(name: string, ...people: string[]) {
  const [t] = await db.query<{ id: string }>("insert into spiral.tags (name) values ($1) returning id", [name]);
  for (const p of people) await db.query("insert into spiral.person_tags (person_id, tag_id) values ($1, $2)", [p, t.id]);
  return t.id;
}

const optOut = (address: string) =>
  db.query("insert into spiral.suppressions (channel, address, reason) values ('email', $1, 'unsubscribed')", [address.toLowerCase()]);

const deps = (over: Partial<NewsletterDeps> = {}): NewsletterDeps => ({
  db,
  ceiling: { email: "live", sms: "live" },
  appUrl: APP,
  encryptionKey: KEY,
  mailFrom: "info@spiralny.com",
  mailboxConnected: true,
  now: () => now,
  ...over,
});

const DRAFT: Draft = {
  name: "December news",
  subject: "What's new, {{first_name|there}}",
  body: "Hi {{first_name|there}},\n\nWe moved.\n\n[Read more](https://spiralny.com/news/)",
  audience: { stages: [...ALL_OPEN], tags: [] },
};

/** A saved draft, scheduled now (as Marcel would), returning its id. */
async function scheduled(draft: Partial<Draft> = {}, at = now): Promise<string> {
  const c = await createNewsletter(db, ME, draft.name ?? DRAFT.name);
  if (!c.ok) throw new Error(c.error);
  const n = (await newsletterById(db, c.id))!;
  const s = await saveNewsletter(db, ME, c.id, n.updatedAt, { ...DRAFT, ...draft });
  if (!s.ok) throw new Error(s.error);
  const r = await scheduleNewsletter(db, ME, c.id, s.updatedAt, at, now);
  if (!r.ok) throw new Error(r.error);
  return c.id;
}

const minutes = (m: number) => {
  now = new Date(now.getTime() + m * 60_000);
};

async function messages(id: string) {
  return db.query<{ id: string; to_address: string; status: string; purpose: string; subject: string; body_text: string; body_html: string; from_name: string; person_id: string }>(
    "select id, to_address, status, purpose, subject, body_text, body_html, from_name, person_id from spiral.messages where newsletter_id = $1 order by to_address",
    [id],
  );
}

/** A fake Gmail that remembers what it sent. */
function fakeEmail() {
  const sent: OutgoingEmail[] = [];
  const provider: EmailProvider & { sent: OutgoingEmail[] } = {
    address: "info@spiralny.com",
    sent,
    async send(m) {
      sent.push(m);
      return { providerId: `gm${sent.length}`, threadKey: `th${sent.length}` };
    },
    async findSent() {
      return null;
    },
  };
  return provider;
}
const dispatchDeps = (email: EmailProvider): DispatchDeps => ({
  db,
  providers: { email, sms: null },
  ceiling: { email: "live", sms: "live" },
  timeZone: "America/New_York",
  now: () => now,
  appUrl: APP,
  encryptionKey: KEY,
});

describe("the rules", () => {
  it("say what's wrong with the words, in words", () => {
    expect(wordsProblems(DRAFT)).toEqual([]);
    expect(wordsProblems({ ...DRAFT, name: " ", subject: "", body: "" })).toEqual(["Give the newsletter a name.", "Write a subject.", "Write the email."]);
    expect(wordsProblems({ ...DRAFT, body: "Hi {{frist_name}}" })[0]).toMatch(/doesn't know \{\{frist_name\}\}/);
    expect(wordsProblems({ ...DRAFT, body: "From {{my_name}}" })[0]).toMatch(/can't use your name/);
    // A name can be missing: it needs a fallback, words or nothing at all.
    expect(wordsProblems({ ...DRAFT, body: "Hi {{first_name}}" })[0]).toMatch(/fallback/);
    expect(wordsProblems({ ...DRAFT, body: "Hi {{first_name|}}" })).toEqual([]);
    expect(wordsProblems({ ...DRAFT, body: "Hi {{contact.first_name|there}}, you're {{email}}" })).toEqual([]);
  });

  it("pace: at most 10 a minute, never into the reserve, and 3 days at most", () => {
    expect(PER_MINUTE).toBe(10);
    expect(perDay(1500)).toBe(1500 - RESERVE);
    expect(maxAudience(1500)).toBe(3 * 1200);
    expect(paceLabel(8, 1200)).toBe("about a minute");
    expect(paceLabel(200, 1200)).toBe("about 20 minutes");
    expect(paceLabel(1200, 1200)).toBe("about 2 hours");
    expect(paceLabel(1201, 1200)).toBe("about a day");
    expect(paceLabel(3600, 1200)).toBe("about 2 days");
  });
});

describe("the words for where it's at", () => {
  const stats = { total: 0, sent: 0, going: 0, failed: 0, notSent: 0, replied: 0, unsubscribed: 0 };
  const row = (over: Partial<NewsletterRow>): NewsletterRow => ({
    id: "n", name: "News", subject: "Hi", body: "Hi", audience: { stages: [...ALL_OPEN], tags: [] }, status: "draft",
    sendAt: null, note: null, updatedAt: T0.toISOString(), updatedBy: "Marcel Bellucci", createdBy: null, scheduledBy: null,
    startedAt: null, finishedAt: null, stats, ...over,
  });
  const tz = "America/New_York";

  it("says today and yesterday in lower case mid-sentence, and only the first name", () => {
    expect(describeNewsletter(row({}), tz, T0)).toEqual({ when: "Draft", result: "Last saved today, 10:00 AM by Marcel.", progress: null });
    const sent = describeNewsletter(row({ status: "sent", startedAt: "2026-12-13T22:17:00Z", stats: { ...stats, total: 8, sent: 6, replied: 2, unsubscribed: 1 } }), tz, T0);
    expect(sent.when).toBe("Sent yesterday, 5:17 PM");
    expect(sent.result).toBe("6 people got it; 2 replied and 1 unsubscribed.");
    expect(describeNewsletter(row({ status: "scheduled", sendAt: "2026-12-15T14:00:00Z" }), tz, T0).when).toBe("Goes out tomorrow, 9:00 AM");
    expect(describeNewsletter(row({ status: "scheduled", sendAt: "2026-12-18T14:00:00Z" }), tz, T0).when).toBe("Goes out Fri, Dec 18, 9:00 AM");
  });

  it("counts progress from what has left, and leaves zeros out of the result", () => {
    const going = describeNewsletter(row({ status: "sending", stats: { ...stats, total: 10, sent: 3, going: 6, failed: 1 } }), tz, T0);
    expect(going).toEqual({ when: "Going out", result: "3 of 10 sent so far.", progress: 0.4 });
    expect(resultLine({ ...stats, sent: 1 })).toBe("1 person got it.");
    expect(resultLine({ ...stats, sent: 1204, replied: 3 })).toBe("1,204 people got it; 3 replied.");
    expect(resultLine(stats)).toBe("Nobody has it yet.");
    expect(describeNewsletter(row({ status: "stopped", finishedAt: T0.toISOString() }), tz, T0)).toMatchObject({ when: "Stopped today, 10:00 AM", result: "Before it started, so nobody got it." });
    expect(describeNewsletter(row({ status: "missed" }), tz, T0).when).toBe("Not sent");
  });
});

describe("who gets it", () => {
  it("only people on the board with an email that isn't opted out, one email per address", async () => {
    await person({ email: "a@x.com" });
    await person({ email: "B@X.com ", stage: "signed" });
    await person({ email: "b@x.com", stage: "contacted" }); // the same address: counted once
    await person({ email: null });
    await person({ email: "not-an-email" });
    await person({ email: "gone@x.com", removed: true });
    await person({ email: "sheet@x.com", origin: "lead_sheet" });
    await person({ email: "no@x.com", stage: "not_interested" });
    await person({ email: "out@x.com" });
    await optOut("out@x.com");

    const c = await countAudience(db, { stages: [...ALL_OPEN], tags: [] });
    expect(c.people).toBe(2);
    expect(c.shared).toBe(1);
    expect(c.noEmail).toBe(2);
    expect(c.optedOut).toBe(1);
    expect(c.byStage).toMatchObject({ new: 1, signed: 1, contacted: 1, not_interested: 1 });

    const all = await countAudience(db, { stages: [...ALL_OPEN, "not_interested"], tags: [] });
    expect(all.people).toBe(3);
  });

  it("narrows to people with any of the chosen tags", async () => {
    const a = await person({ email: "a@x.com" });
    const b = await person({ email: "b@x.com" });
    await person({ email: "c@x.com" });
    const t1 = await tag("park license", a);
    const t2 = await tag("referral agent", b);
    expect((await countAudience(db, { stages: ["new"], tags: [t1] })).people).toBe(1);
    expect((await countAudience(db, { stages: ["new"], tags: [t1, t2] })).people).toBe(2);
    expect((await countAudience(db, { stages: ["new"], tags: [] })).people).toBe(3);
  });
});

describe("drafts and scheduling", () => {
  it("saves only the version that was being edited", async () => {
    const c = await createNewsletter(db, ME, "  Spring  ");
    if (!c.ok) throw new Error();
    const n = (await newsletterById(db, c.id))!;
    expect(n.name).toBe("Spring");
    expect(n.audience.stages).not.toContain("not_interested");
    const first = await saveNewsletter(db, ME, c.id, n.updatedAt, DRAFT);
    expect(first.ok).toBe(true);
    // A second tab still on the old version can't overwrite it.
    const stale = await saveNewsletter(db, ME, c.id, n.updatedAt, { ...DRAFT, subject: "Older" });
    expect(stale).toEqual({ ok: false, error: expect.stringMatching(/changed this newsletter/) });
  });

  it("won't schedule until everything is right, and says what isn't", async () => {
    await setSettings({ companyAddress: "" });
    expect(await scheduleProblems(db, DRAFT)).toEqual(expect.arrayContaining([expect.stringMatching(/postal address/), expect.stringMatching(/Nobody matches/)]));
    await setSettings({});
    await person();
    expect(await scheduleProblems(db, DRAFT)).toEqual([]);
    expect(await scheduleProblems(db, { ...DRAFT, audience: { stages: [], tags: [] } })).toContain("Choose at least one stage under “Who gets it”.");

    const c = await createNewsletter(db, ME, "x");
    if (!c.ok) throw new Error();
    const n = (await newsletterById(db, c.id))!;
    // Saved without a subject: scheduling checks what was saved.
    const s = await saveNewsletter(db, ME, c.id, n.updatedAt, { ...DRAFT, subject: "" });
    if (!s.ok) throw new Error();
    expect(await scheduleNewsletter(db, ME, c.id, s.updatedAt, now, now)).toEqual({ ok: false, error: "Write a subject." });
    expect(await scheduleNewsletter(db, ME, c.id, s.updatedAt, new Date(now.getTime() - 3_600_000), now)).toEqual({ ok: false, error: expect.stringMatching(/passed/) });
  });

  it("too many people for 3 days at the daily limit can't be scheduled", async () => {
    await setSettings({ emailDailyCap: 302 }); // 2 a day after the reserve: 6 in 3 days
    for (let i = 0; i < 7; i++) await person({ email: `p${i}@x.com` });
    expect((await scheduleProblems(db, DRAFT))[0]).toMatch(/more than the 6 who can get it/);
  });

  it("unschedule, duplicate and delete", async () => {
    await person();
    const id = await scheduled({}, new Date(now.getTime() + 86_400_000));
    expect((await newsletterById(db, id))!.status).toBe("scheduled");
    expect(await deleteNewsletter(db, id)).toEqual({ ok: false, error: expect.any(String) });
    expect(await unscheduleNewsletter(db, ME, id)).toEqual({ ok: true });
    expect((await newsletterById(db, id))!.status).toBe("draft");
    const copy = await duplicateNewsletter(db, ME, id);
    if (!copy.ok) throw new Error();
    const c = (await newsletterById(db, copy.id))!;
    expect(c).toMatchObject({ name: "Copy of December news", subject: DRAFT.subject, body: DRAFT.body, status: "draft" });
    expect(await deleteNewsletter(db, copy.id)).toEqual({ ok: true });
    expect(await newsletterById(db, copy.id)).toBeNull();
  });
});

describe("sending", () => {
  it("waits while email isn't On (and says why), then is missed a day after its time", async () => {
    await person();
    await setSettings({ modes: { email: "allowlist", sms: "live" } });
    const id = await scheduled();
    const t = await processNewsletters(deps());
    expect(t.waiting).toMatch(/Test/);
    expect(t.queued).toBe(0);
    expect((await newsletterById(db, id))!.status).toBe("scheduled");
    expect(await whyWaiting(deps({ ceiling: { email: "outbox", sms: "outbox" } }))).toMatch(/switched off/);
    await setSettings({ paused: true });
    expect(await whyWaiting(deps())).toMatch(/paused/);
    expect(await whyWaiting(deps({ mailboxConnected: false }))).toBe("All sending is paused.");
    await setSettings({});
    expect(await whyWaiting(deps({ mailboxConnected: false }))).toMatch(/mailbox/);
    expect(await whyWaiting(deps({ appUrl: null }))).toMatch(/unsubscribe links/);

    await setSettings({ modes: { email: "allowlist", sms: "live" } });
    minutes(24 * 60 + 1);
    const late = await processNewsletters(deps());
    expect(late.missed).toBe(1);
    const n = (await newsletterById(db, id))!;
    expect(n.status).toBe("missed");
    expect(n.note).toMatch(/couldn't start within a day.*Test/);
    expect(await messages(id)).toEqual([]);
    // It never went to anyone, so it can go.
    expect(await deleteNewsletter(db, id)).toEqual({ ok: true });
  });

  it("goes out at most 10 a minute, each person once, as marketing from Spiral NY", async () => {
    for (let i = 0; i < 23; i++) await person({ name: i === 0 ? null : `Pat ${i}`, email: `p${String(i).padStart(2, "0")}@x.com` });
    const id = await scheduled();

    const first = await processNewsletters(deps());
    expect(first).toMatchObject({ waiting: null, started: 1, queued: 10 });
    expect((await newsletterById(db, id))!.status).toBe("sending");
    // Asked again in the same minute (a second server, or the nudge after scheduling): nothing more.
    expect((await processNewsletters(deps())).queued).toBe(0);
    minutes(1);
    expect((await processNewsletters(deps())).queued).toBe(10);
    minutes(1);
    const last = await processNewsletters(deps());
    expect(last).toMatchObject({ queued: 3, finished: 1 });
    expect((await newsletterById(db, id))!.status).toBe("sent");
    minutes(1);
    expect((await processNewsletters(deps())).queued).toBe(0);

    const sent = await messages(id);
    expect(sent).toHaveLength(23);
    expect(new Set(sent.map((m) => m.to_address)).size).toBe(23);
    const nameless = sent.find((m) => m.to_address === "p00@x.com")!;
    expect(nameless.subject).toBe("What's new, there");
    const pat = sent.find((m) => m.to_address === "p01@x.com")!;
    expect(pat).toMatchObject({ purpose: "marketing", from_name: "Spiral NY", subject: "What's new, Pat", status: "queued" });
    expect(pat.body_text).toContain("Hi Pat,");
    expect(pat.body_text).toContain("Read more: https://spiralny.com/news/");
    expect(pat.body_text).toContain(ADDRESS);
    expect(pat.body_text).toContain(`Unsubscribe: ${APP}/u/${unsubscribeToken(pat.id, KEY)}`);
    expect(pat.body_html).toContain(`${APP}/u/${unsubscribeToken(pat.id, KEY)}`);
    expect(pat.body_html).toContain("spiralny-logo@2x.png");
  });

  it("never uses the room kept for replies and automations", async () => {
    await setSettings({ emailDailyCap: RESERVE + 12 });
    for (let i = 0; i < 20; i++) await person({ email: `p${i}@x.com` });
    // 5 emails went out an hour ago, and 3 replies are waiting to go.
    const other = await person({ email: "other@x.com", stage: "not_interested" });
    for (let i = 0; i < 8; i++) {
      const m = await queueMessage(db, { personId: other, channel: "email", purpose: "conversation", to: "other@x.com", bodyText: "x", senderId: ME });
      if (i < 5) await db.query("update spiral.messages set status = 'sent', claimed_at = $2 where id = $1", [m, new Date(now.getTime() - 3_600_000).toISOString()]);
    }
    const id = await scheduled();
    expect((await processNewsletters(deps())).queued).toBe(4); // 12 - 5 sent - 3 waiting
    minutes(1);
    expect((await processNewsletters(deps())).queued).toBe(0); // the 4 now wait to go too
    expect((await newsletterById(db, id))!.stats).toMatchObject({ total: 20, going: 20 });
  });

  it("skips whoever opted out, was removed or changed their email after it started", async () => {
    for (const e of ["a@x.com", "b@x.com", "c@x.com", "d@x.com"]) await person({ email: e });
    const id = await scheduled();
    await setSettings({ emailDailyCap: RESERVE + 1 }); // one this tick, so the rest are still waiting
    expect((await processNewsletters(deps())).queued).toBe(1);
    const waiting = await db.query<{ person_id: string; email: string }>(
      "select person_id, email from spiral.newsletter_recipients where newsletter_id = $1 and status = 'waiting' order by email",
      [id],
    );
    expect(waiting).toHaveLength(3);
    await optOut(waiting[0].email);
    await db.query("update spiral.people set removed_at = now() where id = $1", [waiting[1].person_id]);
    await db.query("update spiral.people set email = 'new@x.com' where id = $1", [waiting[2].person_id]);
    await setSettings({});
    minutes(1);
    const t = await processNewsletters(deps());
    expect(t).toMatchObject({ queued: 0, skipped: 3, finished: 1 });
    const reasons = (await recipients(db, id)).filter((r) => r.state === "not_sent").map((r) => r.note).sort();
    expect(reasons).toEqual(["email_changed", "opted_out", "removed"]);
  });

  it("Stop: nobody else gets it, and what was waiting to go is called back", async () => {
    for (let i = 0; i < 15; i++) await person({ email: `p${i}@x.com` });
    const id = await scheduled();
    await processNewsletters(deps());
    const gmail = fakeEmail();
    // Gmail takes 4 of the 10 before Stop is pressed.
    for (const m of (await messages(id)).slice(0, 4)) await dispatch(dispatchDeps(gmail), { onlyId: m.id });
    const sentBefore = gmail.sent.length;
    expect(sentBefore).toBe(4);
    const r = await stopNewsletter(db, ME, id);
    expect(r).toMatchObject({ ok: true, sent: sentBefore, stopped: 15 - sentBefore });
    minutes(1);
    expect((await processNewsletters(deps())).queued).toBe(0);
    await dispatch(dispatchDeps(gmail));
    expect(gmail.sent.length).toBe(sentBefore);
    const n = (await newsletterById(db, id))!;
    expect(n.status).toBe("stopped");
    expect(n.stats).toMatchObject({ total: 15, sent: sentBefore, going: 0, notSent: 15 - sentBefore });
    expect(await stopNewsletter(db, ME, id)).toEqual({ ok: false, error: expect.any(String) });
    expect(await deleteNewsletter(db, id)).toEqual({ ok: false, error: expect.any(String) });
  });

  it("still going out 3 days after it started: the rest aren't sent, and it says so", async () => {
    for (let i = 0; i < 5; i++) await person({ email: `p${i}@x.com` });
    const id = await scheduled();
    await setSettings({ emailDailyCap: RESERVE + 1 });
    await processNewsletters(deps());
    await db.query("update spiral.messages set status = 'sent', claimed_at = $2 where newsletter_id = $1", [id, now.toISOString()]);
    minutes(72 * 60 + 1);
    const t = await processNewsletters(deps());
    expect(t).toMatchObject({ skipped: 4, finished: 1 });
    const n = (await newsletterById(db, id))!;
    expect(n.status).toBe("sent");
    expect(n.note).toMatch(/last 4 weren't sent/);
  });

  it("Gmail sends it with one-click unsubscribe; it never counts as contact or answers anyone", async () => {
    const jane = await person({ name: "Jane Doe", email: "jane@x.com" });
    const id = await scheduled();
    await processNewsletters(deps());
    const gmail = fakeEmail();
    await dispatch(dispatchDeps(gmail));
    expect(gmail.sent).toHaveLength(1);
    expect(gmail.sent[0].listUnsubscribe?.url).toMatch(`${APP}/api/unsubscribe/`);
    const [p] = await db.query<{ stage: string; last_contacted_at: Date | null }>("select stage, last_contacted_at from spiral.people where id = $1", [jane]);
    expect(p).toEqual({ stage: "new", last_contacted_at: null });
    const convo = await readConversation(db, jane, ME, { ceiling: { email: "live", sms: "live" }, connected: { email: true, sms: false }, timeZone: "America/New_York", now });
    expect(convo!.messages[0]).toMatchObject({ who: "Newsletter", automated: true, subject: "What's new, Jane" });
    expect((await newsletterById(db, id))!.stats).toMatchObject({ total: 1, sent: 1, going: 0 });
  });

  it("counts replies and the unsubscribes that came from it", async () => {
    const a = await person({ email: "a@x.com" });
    const b = await person({ email: "b@x.com" });
    await person({ email: "c@x.com" });
    const id = await scheduled();
    await processNewsletters(deps());
    await dispatch(dispatchDeps(fakeEmail()));
    const sent = await messages(id);
    const toA = sent.find((m) => m.person_id === a)!;
    const [{ rfc_message_id }] = await db.query<{ rfc_message_id: string }>("select rfc_message_id from spiral.messages where id = $1", [toA.id]);
    // a@ answers it, and also sends an out-of-office (which doesn't count).
    for (const auto of [false, true])
      await db.query(
        `insert into spiral.messages (person_id, channel, direction, status, purpose, from_address, to_address, body_text, in_reply_to, is_auto_reply, sent_at)
         values ($1, 'email', 'in', 'received', 'conversation', 'a@x.com', 'info@spiralny.com', 'Thanks!', $2, $3, now())`,
        [a, rfc_message_id, auto],
      );
    // b@ unsubscribes with this email's link; c@ had opted out of something else earlier.
    const toB = sent.find((m) => m.person_id === b)!;
    expect((await unsubscribe(db, unsubscribeToken(toB.id, KEY), KEY)).status).toBe("ok");
    const n = (await newsletterById(db, id))!;
    expect(n.stats).toMatchObject({ total: 3, sent: 3, replied: 1, unsubscribed: 1 });
    const people = await recipients(db, id);
    expect(people[0]).toMatchObject({ personId: a, replied: true });
    expect(people[1]).toMatchObject({ personId: b, unsubscribed: true });
  });

  it("a scheduled time to come waits for it", async () => {
    await person();
    const id = await scheduled({}, new Date(now.getTime() + 2 * 3_600_000));
    expect((await processNewsletters(deps())).started).toBe(0);
    minutes(2 * 60);
    expect((await processNewsletters(deps())).started).toBe(1);
    expect((await newsletterById(db, id))!.status).toBe("sent");
  });

  it("nobody left when it starts: done, and says so", async () => {
    await person({ email: "a@x.com" });
    const id = await scheduled();
    await optOut("a@x.com");
    const t = await processNewsletters(deps());
    expect(t).toMatchObject({ started: 1, finished: 1, queued: 0 });
    expect((await newsletterById(db, id))!).toMatchObject({ status: "sent", note: expect.stringMatching(/Nobody matched/) });
  });
});
