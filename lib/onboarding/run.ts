/**
 * Setting up an approved agent, step by step, each step recorded so a retry never makes anything
 * twice:
 *  1. google    their Workspace account (the address the team approved; the password's hash only).
 *               Marked "creating" with the address before the call: if the reply is lost and that
 *               same address turns out to exist on the retry, it's theirs. An address that was
 *               already taken (a person's or a group's) stops here for the team to choose another:
 *               an account Spiral OS didn't make is never touched.
 *  2. groups    added to Spiral NY's agent group(s).
 *  3. wordpress their SPiRALNY Cloud login, with a random password they replace from the email.
 *  4. emails    "Your SPiRALNY accounts are ready" to them (no password in it, ever), and "New website
 *               profile" to the team with their photo attached (as Zapier's was, so it needs no Spiral
 *               OS login), through the outbox like every other email.
 * Then they're an agent. A step that fails is tried again in 5 and 10 minutes; after the third
 * failure (or at once for something only a person can fix) it waits on the Onboarding page and
 * the team gets a text. One set-up is claimed at a time, and only the claim's holder may record
 * how it went: a slow one whose claim ran out never undoes what the next tick finished.
 */
import type { Db } from "@/lib/db/types";
import { escapeHtml } from "@/lib/messaging/render";
import { brandedEmailHtml } from "@/lib/messaging/render";
import { bodyToHtml, bodyToText } from "@/lib/automations/compose";
import { alertTeam } from "@/lib/messaging/inbound";
import { queueMessage } from "@/lib/messaging/outbox";
import { readSettings } from "@/lib/messaging/settings";
import { SUPPRESSION_LABELS, type SuppressionReason } from "@/lib/messaging/types";
import { toE164 } from "@/lib/phone";
import type { GoogleDirectory } from "@/lib/sources/google-directory";
import { WordPressRoleRefused, type WordPress } from "@/lib/sources/wordpress";
import { passwordCryptOf, type Account, type Steps } from "./store";

type Tx = Pick<Db, "query">;

export const MAX_ATTEMPTS = 3;
const RETRY_MS = 5 * 60_000;
/** Long enough for every step's calls to time out once (Google and WordPress, 60 s each). */
const LOCK_MS = 15 * 60_000;

export type OnboardingDeps = {
  db: Db;
  key: Buffer | null;
  directory: GoogleDirectory | null;
  wordpress: WordPress | null;
  groups: string[];
  orgUnit: string | null;
  /** The team's addresses for "New website profile". */
  notify: string[];
  mailFrom: string;
  appUrl: string | null;
  cloudUrl: string;
  wordpressRole: string;
  now?: () => Date;
};

type Row = {
  id: string;
  person_id: string;
  form_name: string;
  accounts: Account[];
  first_name: string;
  last_name: string;
  personal_email: string | null;
  phone: string | null;
  bio: string | null;
  photo_file_id: string | null;
  password_crypt: string | null;
  google_email: string | null;
  steps: Steps;
  attempts: number;
};

/** Something only a person can fix: no retries, straight to the Onboarding page. */
export class NeedsPerson extends Error {}

export type RunResult = { claimed: number; done: number; failed: number };

export async function runOnboardings(deps: OnboardingDeps, limit = 5): Promise<RunResult> {
  const out: RunResult = { claimed: 0, done: 0, failed: 0 };
  for (let n = 0; n < limit; n++) {
    const now = (deps.now ?? (() => new Date()))();
    // One at a time: the claim (its lock time doubles as the holder's token) covers one set-up.
    const claim = new Date(now.getTime() + LOCK_MS).toISOString();
    const [row] = await deps.db.query<Row>(
      `with due as (
         select id from spiral.onboardings
          where status in ('approved', 'working') and coalesce(next_try_at, now()) <= $1 and (locked_until is null or locked_until < $1)
          order by approved_at limit 1 for update skip locked)
       update spiral.onboardings o set status = 'working', locked_until = $2, updated_at = now() from due where o.id = due.id
       returning o.id, o.person_id, o.form_name, o.accounts, o.first_name, o.last_name, o.personal_email, o.phone, o.bio, o.photo_file_id,
                 o.password_crypt, o.google_email, o.steps, o.attempts`,
      [now.toISOString(), claim],
    );
    if (!row) break;
    out.claimed++;
    try {
      if (await setUp(deps, row, claim)) out.done++;
    } catch (error) {
      if (error instanceof ClaimLost) continue;
      out.failed++;
      await failed(deps, row, error as Error, now, claim);
    }
  }
  return out;
}

const stamp = (state: "done" | "failed" | "skipped" | "creating", note?: string) => ({ state, at: new Date().toISOString(), ...(note ? { note } : {}) });

/** Records a step, while this claim still holds the set-up (else stops: it's someone else's now). */
async function mark(db: Tx, id: string, claim: string, step: keyof Steps, value: ReturnType<typeof stamp>, extra = "") {
  const rows = await db.query(
    `update spiral.onboardings set steps = jsonb_set(steps, $2, $3::jsonb), updated_at = now()${extra} where id = $1 and status = 'working' and locked_until = $4 returning id`,
    [id, `{${step}}`, JSON.stringify(value), claim],
  );
  if (!rows.length) throw new ClaimLost();
}

/** This claim ran out and another tick holds the set-up: stop without recording anything. */
class ClaimLost extends Error {}

/** True when this claim finished it (false: the claim ran out and someone else holds it now). */
async function setUp(deps: OnboardingDeps, o: Row, claim: string): Promise<boolean> {
  const { db } = deps;
  const steps = { ...o.steps };

  // 1. The Google account.
  if (o.accounts.includes("google") && steps.google?.state !== "done") {
    if (!deps.directory) throw new NeedsPerson("Google account set-up isn't connected yet (the provisioning service account).");
    if (!o.google_email) throw new NeedsPerson("No address was chosen for their Google account.");
    // Only an account Spiral OS was making at this very address can be theirs.
    const wasCreating = steps.google?.state === "creating" && steps.google.note === o.google_email;
    const existing = await deps.directory.getUser(o.google_email);
    // Google answers for an alias with the user it belongs to: only one whose own address this is
    // can be the account Spiral OS was making.
    const same = existing?.primaryEmail?.toLowerCase() === o.google_email.toLowerCase();
    if (existing && !(wasCreating && same)) throw new NeedsPerson(`${o.google_email} is already taken in Google Workspace. Choose another address and try again.`);
    if (!existing) {
      if (!o.password_crypt || !deps.key) throw new NeedsPerson("Their password is no longer kept. Send them a new Welcome link.");
      await mark(db, o.id, claim, "google", stamp("creating", o.google_email));
      const made = await deps.directory.insertUser({
        primaryEmail: o.google_email,
        givenName: o.first_name,
        familyName: o.last_name,
        passwordCrypt: passwordCryptOf(o.password_crypt, deps.key),
        personalEmail: o.personal_email,
        phone: toE164(o.phone),
        orgUnitPath: deps.orgUnit,
      });
      if (made === "exists") {
        // Not a user (getUser said so): a group's or an alias's address. Never ours.
        await mark(db, o.id, claim, "google", stamp("failed", o.google_email));
        throw new NeedsPerson(`${o.google_email} is already taken in Google Workspace. Choose another address and try again.`);
      }
    }
    // Google has the hash now: Spiral OS stops keeping it.
    await mark(db, o.id, claim, "google", stamp("done", o.google_email), ", password_crypt = null");
    steps.google = stamp("done");
  }

  // 2. Their group(s).
  if (o.accounts.includes("google") && steps.groups?.state !== "done") {
    if (!deps.groups.length) await mark(db, o.id, claim, "groups", stamp("skipped", "No group is set (ONBOARDING_GROUPS)."));
    else {
      for (const g of deps.groups) if (!(await deps.directory!.isMember(g, o.google_email!))) await deps.directory!.addMember(g, o.google_email!);
      await mark(db, o.id, claim, "groups", stamp("done", deps.groups.join(", ")));
    }
    steps.groups = stamp("done");
  }

  // 3. The SPiRALNY Cloud login: the new company address, or their own for plans without one.
  const cloudLogin = o.accounts.includes("google") ? o.google_email : o.personal_email;
  if (o.accounts.includes("wordpress") && steps.wordpress?.state !== "done") {
    if (!deps.wordpress) throw new NeedsPerson("SPiRALNY Cloud (WordPress) isn't connected yet.");
    if (!cloudLogin) throw new NeedsPerson("They have no email address for a SPiRALNY Cloud login.");
    const had = await deps.wordpress.findByEmail(cloudLogin);
    if (!had) {
      const made = await deps.wordpress
        .createUser({ username: cloudLogin, email: cloudLogin, firstName: o.first_name, lastName: o.last_name, role: deps.wordpressRole })
        .catch((e) => {
          throw e instanceof WordPressRoleRefused ? new NeedsPerson(e.message) : e;
        });
      if (made === "exists" && !(await deps.wordpress.findByEmail(cloudLogin))) throw new NeedsPerson(`The username ${cloudLogin} is taken on spiralny.com by someone with another email.`);
    }
    await mark(db, o.id, claim, "wordpress", stamp("done", had ? `${cloudLogin} (they already had one)` : cloudLogin));
  }

  // 4. The emails, and they're an agent: one transaction, so neither happens twice.
  return db.transaction(async (tx) => {
    const [cur] = await tx.query<{ steps: Steps; status: string; locked_until: Date | string | null }>(
      "select steps, status, locked_until from spiral.onboardings where id = $1 for update",
      [o.id],
    );
    // Someone else's claim now (this one ran out), or finished already: theirs to finish.
    if (cur.status !== "working" || !cur.locked_until || new Date(cur.locked_until).toISOString() !== claim) return false;
    if (cur.steps.emails?.state !== "done") {
      const { companyAddress } = await readSettings(tx);
      // "Your accounts are ready" only when something was set up (a Park License agent gets none);
      // everyone gets their email signature, at their new SPiRALNY address when they have one.
      // Their own address opted out of email (unsubscribed, bounced, spam): the send would be
      // stopped, so nothing is queued to it and the team is told to let them know themselves.
      const own = o.personal_email?.toLowerCase() ?? null;
      const [optOut] = own
        ? await tx.query<{ reason: SuppressionReason }>("select reason from spiral.suppressions where channel = 'email' and address = $1", [own])
        : [];
      const welcome = own && o.accounts.length > 0;
      if (welcome && !optOut) await queueWelcome(tx, deps, o, cloudLogin, companyAddress);
      const signatureTo = ((o.accounts.includes("google") && o.google_email) || o.personal_email)?.toLowerCase() ?? null;
      const signature = signatureTo && !(optOut && signatureTo === own);
      if (signature) await queueSignature(tx, deps, o, signatureTo, companyAddress);
      for (const to of deps.notify) await queueProfile(tx, deps, o, to, companyAddress);
      const missed = optOut && (welcome || signatureTo === own) ? [welcome ? "where to sign in" : "", signatureTo === own ? "their email signature" : ""].filter(Boolean).join(" or ") : "";
      const note = missed ? `${own} is opted out of email (${SUPPRESSION_LABELS[optOut.reason]}), so Spiral OS didn't send ${missed}: tell them yourself.` : undefined;
      await mark(tx, o.id, claim, "emails", stamp("done", note));
      if (note) await alertTeam(tx, { personId: o.person_id, text: `Spiral OS: ${o.first_name} ${o.last_name} is set up, but ${note}`.slice(0, 300), oneOff: true });
    }
    await tx.query("update spiral.onboardings set status = 'done', finished_at = now(), locked_until = null, last_error = null, updated_at = now() where id = $1", [o.id]);
    await tx.query("update spiral.people set kind = 'agent', updated_at = now() where id = $1 and kind <> 'agent'", [o.person_id]);
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'onboarding', $2::jsonb)", [
      o.person_id,
      JSON.stringify({ status: "done", email: o.google_email, cloud: o.accounts.includes("wordpress") ? cloudLogin : null }),
    ]);
    return true;
  });
}

async function failed(deps: OnboardingDeps, o: Row, error: Error, now: Date, claim: string) {
  const person = error instanceof NeedsPerson;
  const attempts = o.attempts + 1;
  const stuck = person || attempts >= MAX_ATTEMPTS;
  const message = (person ? error.message : `It didn't work: ${error.message}`).slice(0, 500);
  await deps.db.transaction(async (tx) => {
    // Only while this claim still holds it: a set-up someone else finished (or is doing) stays theirs.
    const rows = await tx.query(
      `update spiral.onboardings set status = $2, attempts = $3, last_error = $4, next_try_at = $5, locked_until = null, updated_at = now()
        where id = $1 and status = 'working' and locked_until = $6 returning id`,
      [o.id, stuck ? "needs_attention" : "approved", attempts, message, stuck ? null : new Date(now.getTime() + RETRY_MS * attempts).toISOString(), claim],
    );
    if (!rows.length) return;
    if (stuck) {
      await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'onboarding', $2::jsonb)", [
        o.person_id,
        JSON.stringify({ status: "needs_attention", error: message }),
      ]);
      await alertTeam(tx, { personId: o.person_id, text: `Spiral OS: setting up ${o.first_name} ${o.last_name} needs a look. ${message}`.slice(0, 300), oneOff: true });
    }
  });
}

const SIGN_OFF = "Warmest regards,\nThe SPiRALNY team";

/** "Your SPiRALNY accounts are ready": where to sign in. Never a password. */
export function welcomeEmail(o: Pick<Row, "first_name" | "accounts" | "google_email">, cloudLogin: string | null, lostPasswordUrl: string | null, cloudUrl: string): { subject: string; body: string } {
  const parts = [`Hi ${o.first_name || "there"},`, "Welcome to SPiRALNY! Your accounts are ready."];
  if (o.accounts.includes("google") && o.google_email)
    parts.push(
      `Your SPiRALNY email is ${o.google_email}. Sign in to Gmail with it and the password you chose on the Welcome form.`,
      "[Open Gmail](https://mail.google.com/)",
    );
  if (o.accounts.includes("wordpress") && cloudLogin) {
    parts.push(`Your SPiRALNY Cloud login is ${cloudLogin}. First set its password with the link below (it emails you a link to choose one), then sign in at ${cloudUrl}`);
    if (lostPasswordUrl) parts.push(`[Set your Cloud password](${lostPasswordUrl})`);
  }
  parts.push("If anything doesn't work, just reply to this email.", SIGN_OFF);
  return { subject: "Your SPiRALNY accounts are ready", body: parts.join("\n\n") };
}

async function queueWelcome(tx: Tx, deps: OnboardingDeps, o: Row, cloudLogin: string | null, companyAddress: string) {
  const { subject, body } = welcomeEmail(o, cloudLogin, deps.wordpress?.lostPasswordUrl ?? null, deps.cloudUrl);
  await queueMessage(tx, {
    personId: o.person_id,
    channel: "email",
    purpose: "automated",
    to: o.personal_email!.toLowerCase(),
    toName: `${o.first_name} ${o.last_name}`.trim(),
    fromAddress: deps.mailFrom,
    fromName: "Spiral NY",
    subject,
    bodyText: bodyToText(body),
    bodyHtml: brandedEmailHtml({ bodyHtml: bodyToHtml(body), footer: { unsubscribeUrl: null, companyAddress }, logoUrl: logo(deps) }),
    senderId: null,
    quietHours: "ignore",
  });
}

/** Spiral NY's office line and the disclaimer under every signature (from the signature email Zapier sent). */
const OFFICE_PHONE = "212.381.0596";
const SIGNATURE_ADDRESS = ["575 Fifth Avenue", "New York, NY 10017"];
const DISCLAIMER = "Disclaimer: The contents of this e-mail are privileged and confidential and intended for the addressees at the specified e-mail addresses only.";

/** The agent's email signature, filled in with their name, cell and SPiRALNY email (Zapier's left them blank). */
export function signatureLines(o: Pick<Row, "first_name" | "last_name" | "phone" | "google_email" | "personal_email">): string[] {
  const cell = o.phone?.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1.$2.$3");
  return [
    `${o.first_name} ${o.last_name}`.trim(),
    "Licensed Real Estate Salesperson",
    `Office. ${OFFICE_PHONE}`,
    cell ? `Cell. ${cell}` : "",
    o.google_email ?? o.personal_email ?? "",
    ...SIGNATURE_ADDRESS,
  ].filter(Boolean);
}

/** "Your SPiRALNY signature": the block to paste into their email's signature setting. */
async function queueSignature(tx: Tx, deps: OnboardingDeps, o: Row, to: string, companyAddress: string) {
  const lines = signatureLines(o);
  const intro = `Hi ${o.first_name || "there"},\n\nWelcome to SPiRALNY. This is your signature: please add it to your company email (in Gmail, Settings, then Signature).`;
  const text = [intro, lines.join("\n"), DISCLAIMER, SIGN_OFF].join("\n\n");
  const block =
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:1em 0;border-left:3px solid #f26033;padding-left:12px"><tr><td style="font-size:14px;line-height:1.5;color:#252526">` +
    `<strong>${escapeHtml(lines[0])}</strong><br>${lines.slice(1).map((l) => (l.includes("@") ? `<a href="mailto:${escapeHtml(l)}" style="color:#252526">${escapeHtml(l)}</a>` : escapeHtml(l))).join("<br>")}` +
    `<br><span style="font-size:11px;color:#666666">${escapeHtml(DISCLAIMER)}</span></td></tr></table>`;
  await queueMessage(tx, {
    personId: o.person_id,
    channel: "email",
    purpose: "automated",
    to: to.toLowerCase(),
    toName: `${o.first_name} ${o.last_name}`.trim(),
    fromAddress: deps.mailFrom,
    fromName: "Spiral NY",
    subject: "Your SPiRALNY signature",
    bodyText: text,
    bodyHtml: brandedEmailHtml({
      bodyHtml: `${bodyToHtml(intro)}${block}${bodyToHtml(SIGN_OFF)}`,
      footer: { unsubscribeUrl: null, companyAddress },
      logoUrl: logo(deps),
    }),
    senderId: null,
    quietHours: "ignore",
  });
}

/**
 * "New website profile" for the team, who put the agent on spiralny.com: their details, bio and
 * photo. The photo goes as an attachment, named after them (whoever builds the profile may have no
 * Spiral OS login); the link to their record stays for those who do.
 */
async function queueProfile(tx: Tx, deps: OnboardingDeps, o: Row, to: string, companyAddress: string) {
  const name = `${o.first_name} ${o.last_name}`.trim();
  const record = deps.appUrl ? `${deps.appUrl.replace(/\/$/, "")}/leads/${o.person_id}` : null;
  const [photo] = o.photo_file_id
    ? await tx.query<{ filename: string; content_type: string; size_bytes: number; storage_path: string }>(
        "select filename, content_type, size_bytes, storage_path from spiral.files where id = $1",
        [o.photo_file_id],
      )
    : [];
  const lines = [
    `Name: ${name}`,
    o.google_email ? `SPiRALNY email: ${o.google_email}` : o.personal_email ? `Email: ${o.personal_email}` : "",
    o.phone ? `Phone: ${o.phone.replace(/^(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3")}` : "",
    `Form: ${o.form_name}`,
  ].filter(Boolean);
  const photoLine = photo ? "Their photo is attached." : "No photo came with their form.";
  const text = [lines.join("\n"), `Bio:\n${o.bio ?? "(none)"}`, photoLine, record ? `Their record in Spiral OS: ${record}` : ""].filter(Boolean).join("\n\n");
  const html = brandedEmailHtml({
    bodyHtml: `${lines.map((l) => `<p style="margin:0 0 .4em">${escapeHtml(l)}</p>`).join("")}<p style="margin:1em 0 .4em"><strong>Bio</strong></p><p style="margin:0 0 1em;white-space:pre-wrap">${escapeHtml(o.bio ?? "(none)")}</p><p style="margin:0 0 .4em">${escapeHtml(photoLine)}</p>${record ? `<p style="margin:0"><a href="${escapeHtml(record)}" style="color:#252526">Their record in Spiral OS</a></p>` : ""}`,
    footer: { unsubscribeUrl: null, companyAddress },
    logoUrl: logo(deps),
  });
  const messageId = await queueMessage(tx, {
    personId: null,
    channel: "email",
    purpose: "automated",
    to: to.toLowerCase(),
    fromAddress: deps.mailFrom,
    fromName: "Spiral OS",
    subject: `New website profile: ${name}`,
    bodyText: text,
    bodyHtml: html,
    senderId: null,
    quietHours: "ignore",
  });
  if (photo) {
    // The outbox reads the stored copy when it sends (already stripped of EXIF and location).
    await tx.query("insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, storage_path) values ($1, $2, $3, $4, $5)", [
      messageId,
      photoFilename(name, photo.filename),
      photo.content_type,
      photo.size_bytes,
      photo.storage_path,
    ]);
  }
}

/** "Jane Roe photo.jpg": named after them, never the phone's "IMG_1234". */
export function photoFilename(name: string, stored: string): string {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(stored)?.[1]?.toLowerCase() ?? "jpg";
  const who = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${who ? `${who} photo` : "photo"}.${ext}`;
}

const logo = (deps: OnboardingDeps) => (deps.appUrl ? `${deps.appUrl.replace(/\/$/, "")}/brand/spiralny-logo@2x.png` : null);
