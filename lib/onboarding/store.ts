/**
 * Onboarding records: made when a Welcome form is sent, approved (or declined) by the team, and
 * read for the Onboarding page. The password arrives here once, is turned into its SHA-512 crypt
 * hash at once, and only that hash is kept, encrypted, until Google has it.
 */
import { decrypt, encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/types";
import { alertTeam } from "@/lib/messaging/inbound";
import { hashPassword } from "./crypt";
import { unshout } from "@/lib/leads/format";

type Tx = Pick<Db, "query">;

export type Account = "google" | "wordpress";
export type OnboardingStatus = "waiting" | "approved" | "working" | "done" | "needs_attention" | "declined";
export type StepState = { state: "done" | "failed" | "skipped" | "creating"; at: string; note?: string };
export type Steps = Partial<Record<"google" | "groups" | "wordpress" | "emails", StepState>>;

/** "Jane Roe" → "janeroe@spiralny.com" (first and last name together, as Spiral NY's addresses are). */
export function proposeEmail(first: string, last: string, domain: string): string | null {
  const part = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const local = `${part(first)}${part(last)}`.slice(0, 64);
  return local ? `${local}@${domain}` : null;
}

/** An address the team typed for the new account: on the Workspace domain, letters, numbers, . - _ */
export function checkCompanyEmail(email: string, domain: string): string | null {
  const e = email.trim().toLowerCase();
  const [local, host] = e.split("@");
  if (!local || host !== domain) return `Use an address ending in @${domain}.`;
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(local) || local.includes("..")) return "Use letters, numbers, dots, dashes or underscores.";
  return null;
}

export type NewOnboarding = {
  personId: string;
  submissionId: string;
  formSlug: string;
  formName: string;
  accounts: Account[];
  firstName: string;
  lastName: string;
  personalEmail: string | null;
  phone: string | null;
  bio: string | null;
  photoFileId: string | null;
  password: string | null;
  key: Buffer;
  domain: string;
};

export async function createOnboarding(tx: Tx, o: NewOnboarding): Promise<string> {
  const wantsGoogle = o.accounts.includes("google");
  if (wantsGoogle && !o.password) throw new Error("A Welcome form that sets up a Google account needs the password.");
  const passwordCrypt = wantsGoogle && o.password ? encrypt(hashPassword(o.password), o.key) : null;
  const [row] = await tx.query<{ id: string }>(
    `insert into spiral.onboardings (person_id, submission_id, form_slug, form_name, accounts, first_name, last_name, personal_email, phone, bio, photo_file_id, password_crypt, google_email)
     values ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
    [
      o.personId,
      o.submissionId,
      o.formSlug,
      o.formName,
      o.accounts,
      o.firstName,
      o.lastName,
      o.personalEmail,
      o.phone,
      o.bio,
      o.photoFileId,
      passwordCrypt,
      wantsGoogle ? proposeEmail(o.firstName, o.lastName, o.domain) : null,
    ],
  );
  await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'onboarding', $2::jsonb)", [
    o.personId,
    JSON.stringify({ status: "waiting", form: o.formName }),
  ]);
  await alertTeam(tx, { personId: o.personId, text: `Spiral OS: ${`${o.firstName} ${o.lastName}`.trim()} sent the ${o.formName}. Approve their set-up in Onboarding.` });
  return row.id;
}

/** The kept hash, for Google only. */
export const passwordCryptOf = (stored: string, key: Buffer) => decrypt(stored, key);

export type ActionResult = { ok: true } | { ok: false; error: string };

export async function approveOnboarding(db: Db, id: string, input: { googleEmail: string | null }, actorId: string, domain: string): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [o] = await tx.query<{ status: OnboardingStatus; accounts: Account[]; person_id: string; password_crypt: string | null }>(
      "select status, accounts, person_id, password_crypt from spiral.onboardings where id = $1 for update",
      [id],
    );
    if (!o) return { ok: false, error: "That onboarding doesn't exist." };
    if (o.status !== "waiting") return { ok: false, error: "Someone already dealt with this one." };
    let email: string | null = null;
    if (o.accounts.includes("google")) {
      if (!o.password_crypt) return { ok: false, error: "Their password is no longer kept (it waited over 30 days). Send them a new Welcome link." };
      const problem = input.googleEmail ? checkCompanyEmail(input.googleEmail, domain) : "Choose their new email address.";
      if (problem) return { ok: false, error: problem };
      email = input.googleEmail!.trim().toLowerCase();
      const [taken] = await tx.query("select 1 from spiral.onboardings where id <> $1 and lower(google_email) = $2 and status not in ('declined')", [id, email]);
      if (taken) return { ok: false, error: `${email} is already going to someone else here.` };
    }
    await tx.query(
      `update spiral.onboardings set status = 'approved', google_email = $2, approved_by = $3, approved_at = now(), next_try_at = now(), attempts = 0, updated_at = now() where id = $1`,
      [id, email, actorId],
    );
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'onboarding', $3::jsonb)", [
      o.person_id,
      actorId,
      JSON.stringify({ status: "approved", email }),
    ]);
    return { ok: true };
  });
}

/**
 * Declines: nothing more is set up and the password's hash goes. Accounts already made stay (Spiral
 * OS never deletes one): `made` lists them, so the team can remove them where they live.
 */
export async function declineOnboarding(db: Db, id: string, actorId: string): Promise<{ ok: true; made: string[] } | { ok: false; error: string }> {
  return db.transaction(async (tx) => {
    const [o] = await tx.query<{ status: OnboardingStatus; person_id: string; steps: Steps; google_email: string | null }>(
      "select status, person_id, steps, google_email from spiral.onboardings where id = $1 for update",
      [id],
    );
    if (!o) return { ok: false, error: "That onboarding doesn't exist." };
    if (o.status !== "waiting" && o.status !== "needs_attention") return { ok: false, error: "This one can't be declined now." };
    const made = [
      ...(o.steps.google?.state === "done" && o.google_email ? [`their Google account ${o.google_email} (in the Google Admin console; it's a paid seat)`] : []),
      // Asked for, with no answer back: it may well exist.
      ...(o.steps.google?.state === "creating" && o.google_email
        ? [`their Google account ${o.google_email}, if Google made it (it never answered; look in the Google Admin console: it's a paid seat)`]
        : []),
      ...(o.steps.wordpress?.state === "done" && !o.steps.wordpress.note?.includes("they already had one") ? [`their SPiRALNY Cloud login (in WordPress, Users)`] : []),
    ];
    await tx.query(
      "update spiral.onboardings set status = 'declined', password_crypt = null, declined_by = $2, declined_at = now(), locked_until = null, updated_at = now() where id = $1",
      [id, actorId],
    );
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'onboarding', $3::jsonb)", [
      o.person_id,
      actorId,
      JSON.stringify({ status: "declined" }),
    ]);
    return { ok: true, made };
  });
}

/** After a problem is fixed (an address taken, a connection missing): run the remaining steps again. */
export async function retryOnboarding(db: Db, id: string, input: { googleEmail?: string | null }, actorId: string, domain: string): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const [o] = await tx.query<{ status: OnboardingStatus; steps: Steps; accounts: Account[] }>("select status, steps, accounts from spiral.onboardings where id = $1 for update", [id]);
    if (!o) return { ok: false, error: "That onboarding doesn't exist." };
    if (o.status !== "needs_attention") return { ok: false, error: "This one isn't stuck." };
    let email: string | undefined;
    if (input.googleEmail && o.accounts.includes("google") && o.steps.google?.state !== "done") {
      const problem = checkCompanyEmail(input.googleEmail, domain);
      if (problem) return { ok: false, error: problem };
      email = input.googleEmail.trim().toLowerCase();
    }
    await tx.query(
      `update spiral.onboardings set status = 'approved', google_email = coalesce($2, google_email), attempts = 0, last_error = null, next_try_at = now(), locked_until = null, updated_at = now() where id = $1`,
      [id, email ?? null],
    );
    void actorId;
    return { ok: true };
  });
}

/** Hashes kept over 30 days without an approval are dropped: the agent gets a new link instead. */
export async function forgetOldPasswords(db: Tx, now = new Date()): Promise<number> {
  // Waiting for a yes, or stuck waiting on the team: after 30 days the hash goes either way (a set-up
  // that's still going keeps it; Google takes it, and it's dropped, the moment the account is made).
  const rows = await db.query(
    "update spiral.onboardings set password_crypt = null, updated_at = now() where password_crypt is not null and status in ('waiting', 'needs_attention') and created_at < $1 returning id",
    [
      new Date(now.getTime() - 30 * 86400_000).toISOString(),
    ],
  );
  return rows.length;
}

export type OnboardingView = {
  id: string;
  personId: string;
  name: string;
  formName: string;
  accounts: Account[];
  personalEmail: string | null;
  phone: string | null;
  bio: string | null;
  photoFileId: string | null;
  googleEmail: string | null;
  hasPassword: boolean;
  status: OnboardingStatus;
  steps: Steps;
  lastError: string | null;
  createdAt: string;
  /** When it ended: set up (finished) or declined; null while it's still open. */
  finishedAt: string | null;
};

export async function listOnboardings(db: Tx): Promise<OnboardingView[]> {
  const rows = await db.query<{
    id: string;
    person_id: string;
    first_name: string;
    last_name: string;
    form_name: string;
    accounts: Account[];
    personal_email: string | null;
    phone: string | null;
    bio: string | null;
    photo_file_id: string | null;
    google_email: string | null;
    has_password: boolean;
    status: OnboardingStatus;
    steps: Steps;
    last_error: string | null;
    created_at: Date | string;
    finished_at: Date | string | null;
  }>(
    // Everything still open, and the last 10 finished (however long ago), so the page always shows what it has done.
    `with shown as (
       (select o.id from spiral.onboardings o
         where o.status in ('waiting', 'approved', 'working', 'needs_attention')
           and exists (select 1 from spiral.people p where p.id = o.person_id and p.removed_at is null)
         order by o.created_at desc limit 200)
       union all
       (select o.id from spiral.onboardings o where o.status in ('done', 'declined')
         order by coalesce(o.finished_at, o.declined_at, o.created_at) desc limit 10)
     )
     select id, person_id, first_name, last_name, form_name, accounts, personal_email, phone, bio, photo_file_id, google_email,
            password_crypt is not null as has_password, status, steps, last_error, created_at,
            -- When it ended: set up, or declined (the time "Finished lately" is sorted by and shows).
            coalesce(finished_at, declined_at) as finished_at
       from spiral.onboardings o
      where o.id in (select id from shown)
      order by case status when 'needs_attention' then 0 when 'waiting' then 1 when 'approved' then 2 when 'working' then 2 else 3 end,
               coalesce(finished_at, declined_at, created_at) desc`,
  );
  return rows.map((r) => ({
    id: r.id,
    personId: r.person_id,
    name: unshout(`${r.first_name} ${r.last_name}`.trim()),
    formName: r.form_name,
    accounts: r.accounts,
    personalEmail: r.personal_email,
    phone: r.phone,
    bio: r.bio,
    photoFileId: r.photo_file_id,
    googleEmail: r.google_email,
    hasPassword: r.has_password,
    status: r.status,
    steps: r.steps,
    lastError: r.last_error,
    createdAt: new Date(r.created_at).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
  }));
}
