/**
 * Onboarding: SHA-512 crypt against Drepper's published vectors, the addresses Spiral OS proposes
 * and accepts, and whole set-ups on embedded Postgres with fake Google and WordPress: approve →
 * account (from the hash, which is then forgotten), group, Cloud login, emails, agent; a reply lost
 * mid-create; an address someone already has; failures, retries and the team's text; declining.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { formBySlug, submitEntry, syncForms } from "@/lib/forms/store";
import { checkAnswers } from "@/lib/forms/answers";
import type { GoogleDirectory, NewUser } from "@/lib/sources/google-directory";
import { WordPressRoleRefused, type WordPress } from "@/lib/sources/wordpress";
import { hashPassword, sha512Crypt } from "./crypt";
import { photoFilename, runOnboardings, welcomeEmail, type OnboardingDeps } from "./run";
import { approveOnboarding, checkCompanyEmail, declineOnboarding, forgetOldPasswords, listOnboardings, proposeEmail, retryOnboarding } from "./store";

const KEY = Buffer.alloc(32, 5);
const ME = "11111111-1111-4111-8111-111111111111";

describe("SHA-512 crypt", () => {
  // akkadia.org/drepper/SHA-crypt.txt, tests2[] (C strings joined: "morethan" has no space).
  const VECTORS = [
    ["$6$saltstring", "Hello world!", "$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1"],
    ["$6$rounds=10000$saltstringsaltstring", "Hello world!", "$6$rounds=10000$saltstringsaltst$OW1/O6BYHV6BcXZu8QVeXbDWra3Oeqh0sbHbbMCVNSnCM/UrjmM0Dp8vOuZeHBy/YTBmSK6H9qs/y3RnOaw5v."],
    ["$6$rounds=5000$toolongsaltstring", "This is just a test", "$6$rounds=5000$toolongsaltstrin$lQ8jolhgVRVhY4b5pZKaysCLi0QBxGoNeKQzQ3glMhwllF7oGDZxUhx1yxdYcz/e1JSbq3y6JMxxl8audkUEm0"],
    [
      "$6$rounds=1400$anotherlongsaltstring",
      "a very much longer text to encrypt.  This one even stretches over morethan one line.",
      "$6$rounds=1400$anotherlongsalts$POfYwTEok97VWcjxIiSOjiykti.o/pQs.wPvMxQ6Fm7I6IoYN3CmLs66x9t0oSwbtEW7o7UmJEiDwGqd8p4ur1",
    ],
    ["$6$rounds=77777$short", "we have a short salt string but not a short password", "$6$rounds=77777$short$WuQyW2YR.hBNpjjRhpYD/ifIw05xdfeEyQoMxIXbkvr0gge1a1x3yRULJ5CCaUeOxFmtlcGZelFl5CxtgfiAc0"],
    ["$6$rounds=123456$asaltof16chars..", "a short string", "$6$rounds=123456$asaltof16chars..$BtCwjqMJGx5hrJhZywWvt0RLE8uZ4oPwcelCjmw2kSYu.Ec6ycULevoBK25fs2xXgMNrCzIMVcgEJAstJeonj1"],
    ["$6$rounds=10$roundstoolow", "the minimum number is still observed", "$6$rounds=1000$roundstoolow$kUMsbe306n21p9R.FRkW3IGn.S9NPN0x50YhH1xhLsPuWGsUSklZt58jaTfF4ZEQpyUNGc0dqbpBYYBaHHrsX."],
  ];
  it.each(VECTORS)("%s", (setting, key, expected) => expect(sha512Crypt(key, setting)).toBe(expected));

  it("new hashes: a fresh 16-character salt, the default rounds (Google takes ≤ 10,000), and they verify", () => {
    const a = hashPassword("correct horse battery");
    const b = hashPassword("correct horse battery");
    expect(a).toMatch(/^\$6\$[./0-9A-Za-z]{16}\$[./0-9A-Za-z]{86}$/);
    expect(a).not.toBe(b);
    expect(sha512Crypt("correct horse battery", a)).toBe(a);
    expect(sha512Crypt("wrong", a)).not.toBe(a);
  });
});

describe("addresses", () => {
  it("proposes first and last name together, without accents or symbols", () => {
    expect(proposeEmail("Jane", "Roe", "spiralny.com")).toBe("janeroe@spiralny.com");
    expect(proposeEmail("José", "Núñez-García", "spiralny.com")).toBe("josenunezgarcia@spiralny.com");
    expect(proposeEmail("", "  ", "spiralny.com")).toBeNull();
    expect(checkCompanyEmail("Jane.Roe@spiralny.com", "spiralny.com")).toBeNull();
    expect(checkCompanyEmail("jane@gmail.com", "spiralny.com")).toBe("Use an address ending in @spiralny.com.");
    expect(checkCompanyEmail("jane roe@spiralny.com", "spiralny.com")).toBe("Use letters, numbers, dots, dashes or underscores.");
    expect(checkCompanyEmail(".jane@spiralny.com", "spiralny.com")).toBe("Use letters, numbers, dots, dashes or underscores.");
  });

  it("the welcome email says where to sign in, and never carries a password", () => {
    const e = welcomeEmail({ first_name: "Jane", accounts: ["google", "wordpress"], google_email: "janeroe@spiralny.com" }, "janeroe@spiralny.com", "https://spiralny.com/wp-login.php?action=lostpassword", "https://spiralny.com/spiralny-cloud/");
    expect(e.subject).toBe("Your SPiRALNY accounts are ready");
    expect(e.body).toContain("Your SPiRALNY email is janeroe@spiralny.com.");
    expect(e.body).toContain("[Set your Cloud password](https://spiralny.com/wp-login.php?action=lostpassword)");
    expect(e.body).not.toMatch(/password:/i);
    const referral = welcomeEmail({ first_name: "Sam", accounts: ["wordpress"], google_email: null }, "sam@example.com", null, "https://spiralny.com/spiralny-cloud/");
    expect(referral.body).not.toContain("Gmail");
    expect(referral.body).toContain("Your SPiRALNY Cloud login is sam@example.com.");
  });
});

// ---- fakes -----------------------------------------------------------------------------------

function fakeGoogle(taken: string[] = [], groups: string[] = []) {
  const users = new Map<string, NewUser>();
  // An alias answers users.get with the user it belongs to (their own primaryEmail).
  const aliases = new Map<string, string>();
  const members = new Map<string, Set<string>>();
  let failNext = 0;
  let loseReply = false;
  let gate: Promise<void> | null = null;
  const api: GoogleDirectory = {
    async getUser(email) {
      if (aliases.has(email)) return { id: "u9", primaryEmail: aliases.get(email)! };
      return users.has(email) || taken.includes(email) ? { id: "u1", primaryEmail: email } : null;
    },
    async insertUser(u) {
      if (gate) await gate;
      if (failNext > 0) {
        failNext--;
        throw new Error("Google Workspace returned HTTP 503");
      }
      // A group's address: users.get says there's no such user, users.insert says it exists.
      if (users.has(u.primaryEmail) || taken.includes(u.primaryEmail) || groups.includes(u.primaryEmail)) return "exists";
      users.set(u.primaryEmail, u);
      if (loseReply) {
        loseReply = false;
        throw new Error("Google Workspace could not be reached: socket hang up");
      }
      return { id: "u2", primaryEmail: u.primaryEmail };
    },
    async isMember(g, email) {
      return members.get(g)?.has(email) ?? false;
    },
    async addMember(g, email) {
      if (!members.has(g)) members.set(g, new Set());
      members.get(g)!.add(email);
      return "added";
    },
  };
  return { api, users, members, aliases, failTimes: (n: number) => (failNext = n), loseNextReply: () => (loseReply = true), hold: (p: Promise<void> | null) => (gate = p) };
}

function fakeWordPress(existing: string[] = []) {
  const made: { username: string; email: string; role: string }[] = [];
  const api: WordPress = {
    lostPasswordUrl: "https://spiralny.com/wp-login.php?action=lostpassword",
    async findByEmail(email) {
      return existing.includes(email) || made.some((m) => m.email === email) ? { id: 7, email } : null;
    },
    async createUser(u) {
      made.push({ username: u.username, email: u.email, role: u.role });
      return { id: 8 };
    },
  };
  return { api, made };
}

// ---- whole set-ups ---------------------------------------------------------------------------

describe("set-ups", () => {
  let db: Db;
  // Real time plus however far a test has skipped ahead (approvals use the database's own clock).
  let skew = 0;
  const clock = () => new Date(Date.now() + skew);
  beforeEach(async () => {
    skew = 0;
    db = await openPglite();
    await runMigrations(db, { local: true });
    await syncForms(db);
    // The team member who gets alerts.
    await db.query("insert into spiral.profiles (user_id, email, full_name, role, cell_phone, text_alerts) values ($1, 'team@spiralny.com', 'Team', 'team', '+16465550100', true)", [ME]);
  });

  const deps = (g: ReturnType<typeof fakeGoogle> | null, wp: ReturnType<typeof fakeWordPress> | null, now = clock): OnboardingDeps => ({
    db,
    key: KEY,
    directory: g?.api ?? null,
    wordpress: wp?.api ?? null,
    groups: ["agents@spiralny.com"],
    orgUnit: null,
    notify: ["info@spiralny.com"],
    mailFrom: "info@spiralny.com",
    appUrl: "https://os.spiralny.com",
    cloudUrl: "https://spiralny.com/spiralny-cloud/",
    wordpressRole: "agent",
    now,
  });

  async function sendWelcome(slug = "welcome", password = "correct horse battery") {
    const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ($1, 'Jane Roe', 'manual') returning id", [`person-${Math.random()}@example.com`]);
    const form = (await formBySlug(db, slug))!;
    const values = checkAnswers(form.definition, {
      first_name: "Jane",
      last_name: "Roe",
      email: "jane.personal@example.com",
      phone: "6465550134",
      ...(slug === "welcome" ? { password } : {}),
      bio: "Brooklyn rentals.",
      photo: { name: "me.jpg", type: "image/jpeg", size: 10 },
    });
    if (!values.ok) throw new Error(JSON.stringify(values.errors));
    // The photo itself is covered in the forms tests; here it's left out.
    const r = await submitEntry(db, null, {
      form: { ...form, definition: { ...form.definition, fields: form.definition.fields.filter((f) => f.type !== "photo") } },
      values: values.values,
      uploads: [],
      link: { personId: id, nonce: `n${Math.random()}` },
      pageUrl: null,
      now: clock(),
      onboarding: { key: KEY, domain: "spiralny.com" },
    });
    if (!r.ok) throw new Error(r.reason);
    const [o] = await db.query<{ id: string }>("select id from spiral.onboardings where person_id = $1", [id]);
    return { personId: id, onboardingId: o.id };
  }

  it("waits for a yes, then makes the account from the hash, the group, the Cloud login and the emails", async () => {
    const g = fakeGoogle();
    const wp = fakeWordPress();
    const { personId, onboardingId } = await sendWelcome();
    const [waiting] = await listOnboardings(db);
    expect(waiting).toMatchObject({ status: "waiting", googleEmail: "janeroe@spiralny.com", hasPassword: true, accounts: ["google", "wordpress"] });
    // The team got a text; nothing is set up before the yes.
    expect(await db.query("select to_address from spiral.messages where purpose = 'alert'")).toEqual([{ to_address: "+16465550100" }]);
    expect(await runOnboardings(deps(g, wp))).toEqual({ claimed: 0, done: 0, failed: 0 });
    // The password is never in the database as text.
    for (const t of ["onboardings", "form_submissions", "lead_events", "messages", "automation_events"])
      expect(JSON.stringify(await db.query(`select * from spiral.${t}`)), t).not.toContain("correct horse battery");

    expect(await approveOnboarding(db, onboardingId, { googleEmail: "jane@gmail.com" }, ME, "spiralny.com")).toEqual({ ok: false, error: "Use an address ending in @spiralny.com." });
    expect(await approveOnboarding(db, onboardingId, { googleEmail: "Jane.Roe@spiralny.com" }, ME, "spiralny.com")).toEqual({ ok: true });
    expect(await approveOnboarding(db, onboardingId, { googleEmail: "jane.roe@spiralny.com" }, ME, "spiralny.com")).toEqual({ ok: false, error: "Someone already dealt with this one." });
    expect(await runOnboardings(deps(g, wp))).toEqual({ claimed: 1, done: 1, failed: 0 });

    const made = g.users.get("jane.roe@spiralny.com")!;
    expect(made.passwordCrypt).toMatch(/^\$6\$/);
    expect(sha512Crypt("correct horse battery", made.passwordCrypt)).toBe(made.passwordCrypt);
    expect(made).toMatchObject({ givenName: "Jane", familyName: "Roe", personalEmail: "jane.personal@example.com", phone: "+16465550134" });
    expect(g.members.get("agents@spiralny.com")?.has("jane.roe@spiralny.com")).toBe(true);
    expect(wp.made).toEqual([{ username: "jane.roe@spiralny.com", email: "jane.roe@spiralny.com", role: "agent" }]);
    const [o] = await db.query<{ status: string; password_crypt: string | null }>("select status, password_crypt from spiral.onboardings");
    expect(o).toEqual({ status: "done", password_crypt: null });
    const emails = await db.query<{ to_address: string; subject: string; person_id: string | null }>("select to_address, subject, person_id from spiral.messages where channel = 'email' order by created_at");
    expect(emails).toEqual([
      { to_address: "jane.personal@example.com", subject: "Your SPiRALNY accounts are ready", person_id: personId },
      // Their signature goes to their new SPiRALNY address, filled in (never a password anywhere).
      { to_address: "jane.roe@spiralny.com", subject: "Your SPiRALNY signature", person_id: personId },
      { to_address: "info@spiralny.com", subject: "New website profile: Jane Roe", person_id: null },
    ]);
    const [sig] = await db.query<{ body_text: string }>("select body_text from spiral.messages where subject = 'Your SPiRALNY signature'");
    expect(sig.body_text).toContain("Jane Roe\nLicensed Real Estate Salesperson\nOffice. 212.381.0596\nCell. 646.555.0134\njane.roe@spiralny.com\n575 Fifth Avenue");
    expect(sig.body_text).not.toMatch(/correct horse|password:/i);
    expect((await db.query<{ kind: string }>("select kind from spiral.people where id = $1", [personId]))[0].kind).toBe("agent");
    // Running again changes nothing.
    expect(await runOnboardings(deps(g, wp))).toEqual({ claimed: 0, done: 0, failed: 0 });
    expect(wp.made).toHaveLength(1);
  });

  it("Park Your License: nothing to set up, so no \"accounts are ready\"; their signature and the profile still go", async () => {
    const { personId, onboardingId } = await sendWelcome("welcome-park-license");
    expect(await approveOnboarding(db, onboardingId, { googleEmail: null }, ME, "spiralny.com")).toEqual({ ok: true });
    expect(await runOnboardings(deps(fakeGoogle(), fakeWordPress()))).toEqual({ claimed: 1, done: 1, failed: 0 });
    expect(await db.query("select to_address, subject, person_id from spiral.messages where channel = 'email' order by created_at")).toEqual([
      { to_address: "jane.personal@example.com", subject: "Your SPiRALNY signature", person_id: personId },
      { to_address: "info@spiralny.com", subject: "New website profile: Jane Roe", person_id: null },
    ]);
  });

  it("the profile email carries their photo, named after them, and keeps the link to their record (Zapier attached it too)", async () => {
    const { personId, onboardingId } = await sendWelcome("welcome-park-license");
    const [{ id: fileId }] = await db.query<{ id: string }>(
      "insert into spiral.files (person_id, storage_path, filename, content_type, size_bytes, sha256, source, label) values ($1, 'forms/abc', 'IMG_1234.JPG', 'image/jpeg', 2048, 'x', 'upload', 'Upload your professional photo') returning id",
      [personId],
    );
    await db.query("update spiral.onboardings set photo_file_id = $1 where id = $2", [fileId, onboardingId]);
    await approveOnboarding(db, onboardingId, { googleEmail: null }, ME, "spiralny.com");
    expect(await runOnboardings(deps(fakeGoogle(), fakeWordPress()))).toMatchObject({ done: 1 });
    const rows = await db.query<{ subject: string; body_text: string; body_html: string; filename: string | null; content_type: string | null; size_bytes: number | null; storage_path: string | null }>(
      `select m.subject, m.body_text, m.body_html, a.filename, a.content_type, a.size_bytes, a.storage_path
         from spiral.messages m left join spiral.message_attachments a on a.message_id = m.id where m.channel = 'email' order by m.created_at`,
    );
    // Only the profile email carries it; their signature doesn't.
    expect(rows.map((r) => [r.subject, r.filename])).toEqual([
      ["Your SPiRALNY signature", null],
      ["New website profile: Jane Roe", "Jane Roe photo.jpg"],
    ]);
    const profile = rows[1];
    expect(profile).toMatchObject({ content_type: "image/jpeg", size_bytes: 2048, storage_path: "forms/abc" });
    expect(profile.body_text).toContain("Their photo is attached.");
    expect(profile.body_text).toContain(`Their record in Spiral OS: https://os.spiralny.com/leads/${personId}`);
    expect(profile.body_html).toContain(`href="https://os.spiralny.com/leads/${personId}"`);
  });

  it("no photo on the form: the profile email says so, with nothing attached", async () => {
    const { onboardingId } = await sendWelcome("welcome-park-license");
    await approveOnboarding(db, onboardingId, { googleEmail: null }, ME, "spiralny.com");
    await runOnboardings(deps(fakeGoogle(), fakeWordPress()));
    const [p] = await db.query<{ body_text: string }>("select body_text from spiral.messages where subject like 'New website profile%'");
    expect(p.body_text).toContain("No photo came with their form.");
    expect(await db.query("select id from spiral.message_attachments")).toEqual([]);
  });

  it("photo filenames: their name, the stored file's type, nothing a file system refuses", () => {
    expect(photoFilename("Jane Roe", "IMG_1234.JPG")).toBe("Jane Roe photo.jpg");
    expect(photoFilename("José Núñez", "me.png")).toBe("José Núñez photo.png");
    expect(photoFilename('A/B: "C"', "x.webp")).toBe("A B C photo.webp");
    expect(photoFilename("  ", "photo")).toBe("photo.jpg");
  });

  it("their own email opted out: nothing is sent to it, and the team is told to let them know", async () => {
    const { personId, onboardingId } = await sendWelcome();
    await db.query("insert into spiral.suppressions (channel, address, reason) values ('email', 'jane.personal@example.com', 'unsubscribed')");
    expect(await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com")).toEqual({ ok: true });
    expect(await runOnboardings(deps(fakeGoogle(), fakeWordPress()))).toEqual({ claimed: 1, done: 1, failed: 0 });
    // The signature still goes to their new address; nothing to the opted-out one.
    expect(await db.query("select to_address, subject from spiral.messages where channel = 'email' order by created_at")).toEqual([
      { to_address: "janeroe@spiralny.com", subject: "Your SPiRALNY signature" },
      { to_address: "info@spiralny.com", subject: "New website profile: Jane Roe" },
    ]);
    const [o] = await db.query<{ steps: { emails: { note: string } } }>("select steps from spiral.onboardings");
    expect(o.steps.emails.note).toBe("jane.personal@example.com is opted out of email (unsubscribed), so Spiral OS didn't send where to sign in: tell them yourself.");
    const alerts = await db.query<{ body_text: string }>("select body_text from spiral.messages where purpose = 'alert' and person_id = $1 order by created_at", [personId]);
    expect(alerts.at(-1)?.body_text).toContain("Jane Roe is set up, but jane.personal@example.com is opted out of email");
  });

  it("a reply lost while creating: the retry finds the account it made and carries on", async () => {
    const g = fakeGoogle();
    const wp = fakeWordPress();
    const { onboardingId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    g.loseNextReply();
    expect(await runOnboardings(deps(g, wp))).toMatchObject({ failed: 1 });
    skew += 6 * 60_000;
    expect(await runOnboardings(deps(g, wp))).toMatchObject({ done: 1 });
    expect(g.users.size).toBe(1);
  });

  it("a try that failed, then the address became someone's alias: never taken for theirs (review round 4)", async () => {
    const g = fakeGoogle();
    const wp = fakeWordPress();
    const { onboardingId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    g.failTimes(1);
    expect(await runOnboardings(deps(g, wp))).toMatchObject({ failed: 1 });
    // Meanwhile someone in the Admin console gives Marcel the alias janeroe@.
    g.aliases.set("janeroe@spiralny.com", "marcel@spiralny.com");
    skew += 6 * 60_000;
    await runOnboardings(deps(g, wp));
    const [stuck] = await listOnboardings(db);
    expect(stuck).toMatchObject({ status: "needs_attention", lastError: "janeroe@spiralny.com is already taken in Google Workspace. Choose another address and try again." });
    expect(g.members.size).toBe(0);
  });

  it("an address someone already has stops for the team; Try again with another works", async () => {
    const g = fakeGoogle(["janeroe@spiralny.com"]);
    const wp = fakeWordPress(["jane2@spiralny.com"]);
    const { onboardingId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    await runOnboardings(deps(g, wp));
    const [stuck] = await listOnboardings(db);
    expect(stuck).toMatchObject({ status: "needs_attention", lastError: "janeroe@spiralny.com is already taken in Google Workspace. Choose another address and try again." });
    expect(g.users.size).toBe(0); // the existing account was never touched
    expect(await retryOnboarding(db, onboardingId, { googleEmail: "jane2@spiralny.com" }, ME, "spiralny.com")).toEqual({ ok: true });
    expect(await runOnboardings(deps(g, wp))).toMatchObject({ done: 1 });
    // The Cloud login already existed for that address: kept, not made again.
    expect(wp.made).toEqual([]);
    const [{ steps }] = await db.query<{ steps: { wordpress: { note: string } } }>("select steps from spiral.onboardings");
    expect(steps.wordpress.note).toBe("jane2@spiralny.com (they already had one)");
  });

  it("failures are tried again twice, then wait for the team (who get a text); a missing connection waits at once", async () => {
    const g = fakeGoogle();
    const { onboardingId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    g.failTimes(5);
    // (Alerts are at most one per lead per 10 minutes: the "sent the form" one is from earlier.)
    await db.query("update spiral.messages set created_at = now() - interval '11 minutes' where purpose = 'alert'");
    for (let i = 0; i < 3; i++) {
      await runOnboardings(deps(g, fakeWordPress()));
      skew += 20 * 60_000;
    }
    const [o] = await listOnboardings(db);
    expect(o.status).toBe("needs_attention");
    expect(o.lastError).toBe("It didn't work: Google Workspace returned HTTP 503");
    expect(await db.query("select count(*)::int as n from spiral.messages where purpose = 'alert'")).toEqual([{ n: 2 }]); // sent the form, then stuck

    const second = await sendWelcome("welcome-referral");
    await approveOnboarding(db, second.onboardingId, { googleEmail: null }, ME, "spiralny.com");
    await runOnboardings(deps(g, null));
    const ref = (await listOnboardings(db)).find((x) => x.id === second.onboardingId)!;
    expect(ref).toMatchObject({ status: "needs_attention", lastError: "SPiRALNY Cloud (WordPress) isn't connected yet.", accounts: ["wordpress"], hasPassword: false });
  });

  it("never takes someone else's account: not a group's address, and not after the team picks another address mid-way", async () => {
    // jim@ is a colleague's account; janeroe@ turns out to be a group's address.
    const g = fakeGoogle(["jim@spiralny.com"], ["janeroe@spiralny.com"]);
    const wp = fakeWordPress();
    const { onboardingId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    await runOnboardings(deps(g, wp));
    const [stuck] = await listOnboardings(db);
    expect(stuck).toMatchObject({ status: "needs_attention", lastError: expect.stringContaining("already taken") });
    expect(stuck.steps.google?.state).toBe("failed");
    // The team picks an address that's taken too: it stops again, Jim's account untouched.
    await retryOnboarding(db, onboardingId, { googleEmail: "jim@spiralny.com" }, ME, "spiralny.com");
    await runOnboardings(deps(g, wp));
    expect((await listOnboardings(db))[0]).toMatchObject({ status: "needs_attention", lastError: expect.stringContaining("jim@spiralny.com is already taken") });
    expect(g.members.get("agents@spiralny.com")?.has("jim@spiralny.com") ?? false).toBe(false);

    // Google fails while making the account at one address ("creating" stays); the team then picks
    // another address that someone already has: that's never taken for the account being made.
    const second = await sendWelcome();
    await approveOnboarding(db, second.onboardingId, { googleEmail: "jane.roe@spiralny.com" }, ME, "spiralny.com");
    g.failTimes(3);
    for (let i = 0; i < 3; i++) {
      await runOnboardings(deps(g, wp));
      skew += 20 * 60_000;
    }
    const row = (await listOnboardings(db)).find((x) => x.id === second.onboardingId)!;
    expect(row.steps.google).toMatchObject({ state: "creating", note: "jane.roe@spiralny.com" });
    await retryOnboarding(db, second.onboardingId, { googleEmail: "jim@spiralny.com" }, ME, "spiralny.com");
    await runOnboardings(deps(g, wp));
    expect((await listOnboardings(db)).find((x) => x.id === second.onboardingId)).toMatchObject({ status: "needs_attention" });
    expect(await db.query("select 1 from spiral.messages where subject = 'Your SPiRALNY accounts are ready'")).toEqual([]);
  });

  it("a set-up whose claim ran out is finished by the next tick, and the slow one's failure changes nothing", async () => {
    const g = fakeGoogle();
    const wp = fakeWordPress();
    const { onboardingId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    // The first tick's account call hangs (a slow Google).
    let release!: () => void;
    g.hold(new Promise<void>((r) => (release = r)));
    const t0 = Date.now();
    const first = runOnboardings(deps(g, wp, () => new Date(t0)));
    await new Promise((r) => setTimeout(r, 100));
    g.hold(null);
    // Past the claim: the next tick takes it and finishes everything.
    expect(await runOnboardings(deps(g, wp, () => new Date(t0 + 16 * 60_000)))).toMatchObject({ claimed: 1, done: 1 });
    release();
    await first; // its account call now says "exists": an error, but it holds no claim any more
    expect(await db.query("select status, last_error, steps->'google'->>'state' as google from spiral.onboardings where id = $1", [onboardingId])).toEqual([
      { status: "done", last_error: null, google: "done" },
    ]);
  });

  it("a role the Cloud site refuses waits for the team, saying what to change", async () => {
    const wp = fakeWordPress();
    wp.api.createUser = async (u) => {
      throw new WordPressRoleRefused(u.role);
    };
    const { onboardingId } = await sendWelcome("welcome-referral");
    await approveOnboarding(db, onboardingId, { googleEmail: null }, ME, "spiralny.com");
    expect(await runOnboardings(deps(null, wp))).toMatchObject({ failed: 1 });
    expect((await listOnboardings(db))[0]).toMatchObject({ status: "needs_attention", lastError: expect.stringContaining("Set WORDPRESS_ROLE to a role it has") });
  });

  it("declining after the account was made says what stays; a removed lead's link no longer works", async () => {
    const g = fakeGoogle();
    const { onboardingId, personId } = await sendWelcome();
    await approveOnboarding(db, onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    await runOnboardings(deps(g, null)); // the account and group are made; Cloud isn't connected
    expect((await listOnboardings(db))[0].status).toBe("needs_attention");
    expect(await declineOnboarding(db, onboardingId, ME)).toEqual({ ok: true, made: ["their Google account janeroe@spiralny.com (in the Google Admin console; it's a paid seat)"] });

    await db.query("update spiral.people set removed_at = now() where id = $1", [personId]);
    const form = (await formBySlug(db, "welcome-referral"))!;
    const values = checkAnswers(form.definition, { first_name: "Jane", last_name: "Roe", email: "jane.personal@example.com", phone: "6465550134", bio: "B", photo: { name: "a.jpg", type: "image/jpeg", size: 10 } });
    if (!values.ok) throw new Error("bad answers");
    const r = await submitEntry(db, null, {
      form: { ...form, definition: { ...form.definition, fields: form.definition.fields.filter((f) => f.type !== "photo") } },
      values: values.values,
      uploads: [],
      link: { personId, nonce: "n-removed-lead" },
      pageUrl: null,
      now: clock(),
      onboarding: { key: KEY, domain: "spiralny.com" },
    });
    expect(r).toEqual({ ok: false, reason: "unknown_person" });
  });

  it("finished lately: each shows when it ended (declined too), newest end first", async () => {
    const early = await sendWelcome();
    const late = await sendWelcome(); // sent after the first, but declined before it
    await declineOnboarding(db, late.onboardingId, ME);
    await db.query("update spiral.onboardings set declined_at = now() - interval '2 hours' where id = $1", [late.onboardingId]);
    await declineOnboarding(db, early.onboardingId, ME);
    const finished = (await listOnboardings(db)).filter((o) => o.status === "declined");
    expect(finished.map((o) => o.id)).toEqual([early.onboardingId, late.onboardingId]);
    const [declinedAt] = await db.query<{ declined_at: Date | string }>("select declined_at from spiral.onboardings where id = $1", [late.onboardingId]);
    // The time shown is the decline, not the form's: it reads in the same order as the list.
    expect(finished[1].finishedAt).toBe(new Date(declinedAt.declined_at).toISOString());
    expect(finished[1].finishedAt! < finished[1].createdAt).toBe(true);
  });

  it("declining deletes the hash; hashes waiting over 30 days are forgotten", async () => {
    const a = await sendWelcome();
    expect(await declineOnboarding(db, a.onboardingId, ME)).toEqual({ ok: true, made: [] });
    expect((await db.query<{ password_crypt: string | null }>("select password_crypt from spiral.onboardings where id = $1", [a.onboardingId]))[0].password_crypt).toBeNull();
    const b = await sendWelcome();
    expect(await forgetOldPasswords(db, new Date(Date.now() + 29 * 86400_000))).toBe(0);
    expect(await forgetOldPasswords(db, new Date(Date.now() + 31 * 86400_000))).toBe(1);
    // A set-up stuck waiting on the team forgets it too.
    const c = await sendWelcome();
    await approveOnboarding(db, c.onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com");
    await runOnboardings(deps(null, fakeWordPress()));
    expect(await forgetOldPasswords(db, new Date(Date.now() + 31 * 86400_000))).toBe(1);
    expect(await approveOnboarding(db, b.onboardingId, { googleEmail: "janeroe@spiralny.com" }, ME, "spiralny.com")).toEqual({
      ok: false,
      error: "Their password is no longer kept (it waited over 30 days). Send them a new Welcome link.",
    });
  });
});
