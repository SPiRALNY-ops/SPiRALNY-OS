/**
 * Checking what someone typed into a form, the same way in the browser (to say what's wrong at
 * once) and on the server (which decides). Errors are in plain words, one per field. Client-safe.
 */
import { plainName } from "@/lib/names";
import { normalizePlan, type Plan } from "@/lib/plans";
import type { Field, FormDefinition } from "./definition";

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 100;

export type FileInfo = { name: string; type: string; size: number };
export type Values = Record<string, string | boolean | FileInfo | null>;
export type Checked = { ok: true; values: Values } | { ok: false; errors: Record<string, string> };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** "(646) 555-0134", "+1 646 555 0134", "646.555.0134" → "6465550134" (US numbers only). */
export function usPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? ten : null;
}

function checkOne(f: Field, raw: string | FileInfo | null | undefined): { value: Values[string] } | { error: string } {
  if (f.type === "checkbox" || f.type === "sms_consent") {
    const on = raw === "on" || raw === "true" || raw === "yes";
    if (f.required && !on) return { error: "Tick this to send the form." };
    return { value: on };
  }
  if (f.type === "photo") {
    const file = raw && typeof raw === "object" && raw.size > 0 ? raw : null;
    if (!file) return f.required ? { error: "Add a photo." } : { value: null };
    if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return { error: "Add a JPEG, PNG or WebP photo." };
    if (file.size > PHOTO_MAX_BYTES) return { error: "The photo is over 10 MB. Add a smaller one." };
    return { value: file };
  }
  const s = typeof raw === "string" ? (f.type === "password" ? raw : raw.trim()) : "";
  if (!s) return f.required ? { error: f.type === "select" ? "Choose one." : "Fill this in to send the form." } : { value: null };
  switch (f.type) {
    case "email":
      if (s.length > 254 || !EMAIL.test(s)) return { error: "That doesn't look like an email address." };
      return { value: s.toLowerCase() };
    case "phone": {
      const p = usPhone(s);
      return p ? { value: p } : { error: "Enter a US phone number with its area code." };
    }
    case "select":
      return f.options?.includes(s) ? { value: s } : { error: "Choose one of the options." };
    case "password":
      if (s.length < PASSWORD_MIN) return { error: `Use at least ${PASSWORD_MIN} characters.` };
      if (s.length > PASSWORD_MAX) return { error: `Use at most ${PASSWORD_MAX} characters.` };
      if (s !== s.trim()) return { error: "Don't start or end it with a space." };
      return { value: s };
    case "long_text":
      return s.length > 5000 ? { error: "That's too long: keep it under 5,000 characters." } : { value: s };
    default:
      return s.length > 300 ? { error: "That's too long: keep it under 300 characters." } : { value: s };
  }
}

/** Answers that become the person's name must be a name (never a web address: see plainName). */
const NAME_TARGETS = new Set(["first_name", "last_name", "full_name"]);

/** Said under the email (or phone) field when a form that needs one of them has neither. */
export const NO_CONTACT = "Add your email or phone number, so Spiral NY can get back to you.";

/**
 * `needsContact`: the form is how Spiral OS knows who sent it (every form but a Welcome form, whose
 * link says who): when its email and phone fields are both optional, one of them must be given.
 */
export function checkAnswers(d: FormDefinition, input: Record<string, string | FileInfo | null | undefined>, opts: { needsContact?: boolean } = {}): Checked {
  const values: Values = {};
  const errors: Record<string, string> = {};
  for (const f of d.fields) {
    let r = checkOne(f, input[f.key]);
    if ("value" in r && typeof r.value === "string" && f.target && NAME_TARGETS.has(f.target) && !plainName(r.value))
      r = { error: "Type just your name here." };
    if ("error" in r) errors[f.key] = r.error;
    else values[f.key] = r.value;
  }
  if (opts.needsContact) {
    const contact = d.fields.filter((f) => f.target === "email" || f.target === "phone");
    if (contact.length && contact.every((f) => !values[f.key] && !errors[f.key])) errors[contact[0].key] = NO_CONTACT;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

/** What a sent form says about the person: their name, email, phone, license and plan. */
export function personFrom(d: FormDefinition, v: Values): { fullName: string | null; email: string | null; phone: string | null; licenseNumber: string | null; plan: Plan | null } {
  const by = (t: string) => {
    const f = d.fields.find((x) => x.target === t);
    const val = f ? v[f.key] : null;
    return typeof val === "string" && val ? val : null;
  };
  const first = by("first_name");
  const last = by("last_name");
  const fullName = (by("full_name") ?? [first, last].filter(Boolean).join(" ")) || null;
  return { fullName: fullName?.replace(/\s+/g, " ") ?? null, email: by("email"), phone: by("phone"), licenseNumber: by("license_number"), plan: normalizePlan(by("plan")) };
}

export type StoredAnswer = { key: string; label: string; value?: string; file?: { id: string; name: string } };

/** The answers kept with the entry: never the password, and the consent is kept on its own. */
export function storedAnswers(d: FormDefinition, v: Values, files: Record<string, { id: string; name: string }>): StoredAnswer[] {
  const out: StoredAnswer[] = [];
  for (const f of d.fields) {
    if (f.type === "password" || f.type === "sms_consent") continue;
    const val = v[f.key];
    if (f.type === "photo") {
      if (files[f.key]) out.push({ key: f.key, label: f.label, file: files[f.key] });
    } else if (typeof val === "boolean") out.push({ key: f.key, label: f.label, value: val ? "Yes" : "No" });
    else if (typeof val === "string" && val) out.push({ key: f.key, label: f.label, value: val });
  }
  return out;
}
