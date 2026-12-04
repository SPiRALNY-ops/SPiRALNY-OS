/**
 * Forms in the database: the four rebuilt from HighLevel (created once, never overwritten, so
 * changes made in Settings stay), reading them, saving a change, and taking in what someone sent:
 * the person (found or added), the photo (metadata removed), the entry, and the event that starts
 * automations (the contact form's reply; the Welcome form's onboarding).
 */
import { createHash, randomUUID } from "node:crypto";
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { upsertPerson } from "@/lib/people";
import { fileKey, type Storage } from "@/lib/storage";
import { personFrom, storedAnswers, type Values } from "./answers";
import { FORM_LIBRARY, FormDefinitionSchema, formProblems, type FormDefinition, type FormKind } from "./definition";
import { createOnboarding } from "@/lib/onboarding/store";
import { stripMetadata } from "./photo";

type Tx = Pick<Db, "query">;

export type FormRow = { id: string; slug: string; name: string; kind: FormKind; definition: FormDefinition; status: "active" | "paused"; updated_at: string };

/**
 * Creates the library's forms that don't exist yet, and brings ones nobody has changed in Settings
 * up to the code's version. A form someone changed is never touched.
 */
export async function syncForms(db: Tx): Promise<number> {
  let created = 0;
  for (const f of FORM_LIBRARY) {
    const rows = await db.query(
      `insert into spiral.forms (slug, name, kind, definition) values ($1, $2, $3, $4::jsonb)
       on conflict (slug) do update set name = excluded.name, definition = excluded.definition, updated_at = now()
        where spiral.forms.updated_by is null and spiral.forms.definition <> excluded.definition
       returning id`,
      [
      f.slug,
      f.name,
      f.kind,
      JSON.stringify(f.definition),
    ]);
    created += rows.length;
  }
  return created;
}

const iso = (v: Date | string) => new Date(v).toISOString();

export async function formBySlug(db: Tx, slug: string): Promise<FormRow | null> {
  if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(slug)) return null;
  const [r] = await db.query<FormRow & { updated_at: Date | string }>("select id, slug, name, kind, definition, status, updated_at from spiral.forms where slug = $1", [slug]);
  if (!r) return null;
  const d = FormDefinitionSchema.safeParse(r.definition);
  return d.success ? { ...r, definition: d.data, updated_at: iso(r.updated_at) } : null;
}

export type FormSummary = FormRow & { entries: number; lastEntryAt: string | null; recent: number };

export async function listForms(db: Tx): Promise<FormSummary[]> {
  const rows = await db.query<FormRow & { updated_at: Date | string; entries: number; recent: number; last_entry_at: Date | string | null }>(
    `select f.id, f.slug, f.name, f.kind, f.definition, f.status, f.updated_at,
            (select count(*)::int from spiral.form_submissions e where e.form_id = f.id) as entries,
            (select count(*)::int from spiral.form_submissions e where e.form_id = f.id and e.created_at > now() - interval '30 days') as recent,
            (select max(created_at) from spiral.form_submissions e where e.form_id = f.id) as last_entry_at
       from spiral.forms f
      order by case f.kind when 'contact' then 0 when 'welcome' then 1 else 2 end, f.name`,
  );
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    kind: r.kind,
    definition: r.definition,
    status: r.status,
    updated_at: iso(r.updated_at),
    entries: r.entries,
    recent: r.recent,
    lastEntryAt: r.last_entry_at ? iso(r.last_entry_at) : null,
  }));
}

export type SaveResult = { ok: true } | { ok: false; error: string };

/** Saves a change to a form. Its kind and address never change (links and embeds point at it). */
export async function saveForm(db: Db, slug: string, input: { name: string; status: "active" | "paused"; definition: unknown }, actorId: string | null): Promise<SaveResult> {
  const current = await formBySlug(db, slug);
  if (!current) return { ok: false, error: "That form doesn't exist." };
  const parsed = FormDefinitionSchema.safeParse(input.definition);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Something in the form isn't right." };
  const problems = formProblems(current.kind, parsed.data);
  if (problems.length) return { ok: false, error: problems[0] };
  const name = input.name.trim().slice(0, 80);
  if (!name) return { ok: false, error: "Give the form a name." };
  await db.query("update spiral.forms set name = $2, status = $3, definition = $4::jsonb, updated_at = now(), updated_by = $5 where slug = $1", [
    slug,
    name,
    input.status,
    JSON.stringify(parsed.data),
    actorId,
  ]);
  return { ok: true };
}

export type Upload = { key: string; name: string; bytes: Uint8Array };

export type SubmitInput = {
  form: FormRow;
  values: Values;
  uploads: Upload[];
  /** Welcome forms: the person the single-use link was made for, and its nonce. */
  link?: { personId: string; nonce: string };
  pageUrl: string | null;
  now: Date;
  /** Welcome forms: the key that seals the password's hash, and the Workspace domain for the new address. */
  onboarding?: { key: Buffer; domain: string };
};

export type SubmitResult =
  | { ok: true; personId: string; entryId: string }
  | { ok: false; reason: "used" | "unknown_person" | "no_contact" | "no_storage" | "bad_photo"; field?: string };

export async function submitEntry(db: Db, storage: Storage | null, input: SubmitInput): Promise<SubmitResult> {
  const { form, values, now } = input;
  const d = form.definition;

  // The photo's bytes are kept first (outside the transaction); a failed entry leaves an unused file.
  const files: Record<string, { id: string; name: string; type: string; size: number; sha256: string; label: string }> = {};
  for (const u of input.uploads) {
    if (!storage) return { ok: false, reason: "no_storage", field: u.key };
    let clean: ReturnType<typeof stripMetadata>;
    try {
      clean = stripMetadata(u.bytes);
    } catch {
      return { ok: false, reason: "bad_photo", field: u.key };
    }
    const id = randomUUID();
    await storage.put(fileKey(id), clean.bytes, clean.type);
    const ext = clean.type === "image/png" ? "png" : clean.type === "image/webp" ? "webp" : "jpg";
    const base = u.name.replace(/\.[^.]*$/, "").replace(/[^\w .-]+/g, "").trim().slice(0, 80) || "photo";
    files[u.key] = {
      id,
      name: `${base}.${ext}`,
      type: clean.type,
      size: clean.bytes.length,
      sha256: createHash("sha256").update(clean.bytes).digest("hex"),
      label: d.fields.find((f) => f.key === u.key)?.label ?? "Photo",
    };
  }

  return db.transaction(async (tx) => {
    const who = personFrom(d, values);
    let personId: string | null;
    if (input.link) {
      // A lead the team removed from Leads isn't set up: their link no longer works.
      const [p] = await tx.query<{ id: string }>("select id from spiral.people where id = $1 and removed_at is null for update", [input.link.personId]);
      if (!p) return { ok: false, reason: "unknown_person" } as const;
      personId = p.id;
      // Only blanks are filled: the team's record stays as they keep it. An email another record
      // already has stays off this one (the set-up still uses it as their personal address).
      await tx.query(
        `update spiral.people set full_name = coalesce(full_name, $2), phone = coalesce(phone, $4), updated_at = now(),
                email = coalesce(email, case when not exists (select 1 from spiral.people o where lower(o.email) = lower($3) and o.id <> $1) then $3 end)
          where id = $1`,
        [personId, who.fullName, who.email, who.phone],
      );
    } else {
      personId = await upsertPerson(tx, {
        fullName: who.fullName,
        email: who.email,
        phone: who.phone,
        licenseNumber: who.licenseNumber,
        seenAt: now,
        signed: false,
        plan: who.plan,
        origin: "website",
        via: form.kind === "contact" ? "contact_form" : "form",
      });
      // No email or phone to know them by (checkAnswers asks for one; this is the last guard).
      if (!personId) return { ok: false, reason: "no_contact" } as const;
    }

    for (const f of Object.values(files)) {
      await tx.query(
        `insert into spiral.files (id, person_id, storage_path, filename, content_type, size_bytes, sha256, source, label) values ($1, $2, $3, $4, $5, $6, $7, 'upload', $8)`,
        [f.id, personId, fileKey(f.id), f.name, f.type, f.size, f.sha256, f.label],
      );
    }
    const consentField = d.fields.find((f) => f.type === "sms_consent");
    const consent = consentField ? { agreed: values[consentField.key] === true, text: consentField.label, at: now.toISOString() } : null;
    const answers = storedAnswers(d, values, Object.fromEntries(Object.entries(files).map(([k, f]) => [k, { id: f.id, name: f.name }])));
    const inserted = await tx.query<{ id: string }>(
      `insert into spiral.form_submissions (form_id, person_id, form_name, answers, sms_consent, link_nonce, page_url, created_at)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8) on conflict (link_nonce) do nothing returning id`,
      [form.id, personId, form.name, JSON.stringify(answers), consent ? JSON.stringify(consent) : null, input.link?.nonce ?? null, input.pageUrl?.slice(0, 500) ?? null, now.toISOString()],
    );
    if (!inserted.length) throw new LinkUsed();
    const entryId = inserted[0].id;
    // The same person sending the same open form again within a day starts nothing a second time:
    // the thanks email and the team's text went out the first time, and since anyone can type
    // someone else's email into a public form, one address can't be emailed over and over.
    const [again] = input.link
      ? []
      : await tx.query(
          `select 1 from spiral.form_submissions where form_id = $1 and person_id = $2 and id <> $3 and created_at > $4::timestamptz - interval '1 day' limit 1`,
          [form.id, personId, entryId, now.toISOString()],
        );
    if (form.kind === "welcome") {
      if (!input.onboarding) throw new Error("A Welcome form needs the onboarding key and domain.");
      const text = (k: string) => (typeof values[k] === "string" ? (values[k] as string) : null);
      const first = d.fields.find((f) => f.target === "first_name");
      const last = d.fields.find((f) => f.target === "last_name");
      const [firstName, ...rest] = (who.fullName ?? "").split(" ");
      const password = d.fields.find((f) => f.type === "password");
      const bio = d.fields.find((f) => f.type === "long_text");
      const photo = d.fields.find((f) => f.type === "photo");
      await createOnboarding(tx, {
        personId,
        submissionId: entryId,
        formSlug: form.slug,
        formName: form.name,
        accounts: d.accounts ?? [],
        firstName: (first ? text(first.key) : null) ?? firstName ?? "",
        lastName: (last ? text(last.key) : null) ?? rest.join(" "),
        personalEmail: who.email,
        phone: who.phone,
        bio: bio ? text(bio.key) : null,
        photoFileId: photo ? (files[photo.key]?.id ?? null) : null,
        password: password ? text(password.key) : null,
        key: input.onboarding.key,
        domain: input.onboarding.domain,
      });
    }
    await emit(tx, {
      type: "form.submitted",
      personId,
      at: now,
      data: { formId: form.id, formSlug: form.slug, formName: form.name, formKind: form.kind, entryId, entryType: "complete", ...(who.plan ? { plan: who.plan } : {}) },
      starts: !again,
    });
    return { ok: true, personId, entryId } as const;
  }).catch((error) => {
    if (error instanceof LinkUsed) return { ok: false, reason: "used" } as const;
    throw error;
  });
}

/** Thrown inside the transaction so nothing of a second use of a link is kept. */
class LinkUsed extends Error {}

export type EntryView = { id: string; formName: string; personId: string | null; personName: string | null; at: string; answers: ReturnType<typeof storedAnswers>; smsConsent: boolean | null };

export async function recentEntries(db: Tx, formId: string, limit = 25): Promise<EntryView[]> {
  const rows = await db.query<{ id: string; form_name: string; person_id: string | null; full_name: string | null; email: string | null; created_at: Date | string; answers: EntryView["answers"]; sms_consent: { agreed: boolean } | null }>(
    `select e.id, e.form_name, e.person_id, p.full_name, p.email, e.created_at, e.answers, e.sms_consent
       from spiral.form_submissions e left join spiral.people p on p.id = e.person_id
      where e.form_id = $1 order by e.created_at desc limit $2`,
    [formId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    formName: r.form_name,
    personId: r.person_id,
    personName: r.full_name ?? r.email,
    at: iso(r.created_at),
    answers: r.answers,
    smsConsent: r.sms_consent ? r.sms_consent.agreed : null,
  }));
}
