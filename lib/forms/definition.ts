/**
 * Spiral OS's own forms (Leads v2 R4): the website's contact form and the Welcome (onboarding)
 * forms, rebuilt from HighLevel's. A form is a checked definition: its fields, its wording, and
 * what happens after it's sent. Client-safe: the builder, the public page and the server all use it.
 */
import { z } from "zod";

export const FIELD_TYPES = [
  { key: "text", label: "Short answer" },
  { key: "long_text", label: "Long answer" },
  { key: "email", label: "Email address" },
  { key: "phone", label: "Phone number" },
  { key: "select", label: "Choose one" },
  { key: "checkbox", label: "Tick box" },
  { key: "sms_consent", label: "Texting consent" },
  { key: "photo", label: "Photo" },
  { key: "password", label: "Password (Welcome forms only)" },
] as const;
export type FieldType = (typeof FIELD_TYPES)[number]["key"];

/** Where an answer goes on the lead's record (the rest stay as the form's answers). */
export const FIELD_TARGETS = [
  { key: "full_name", label: "Their name" },
  { key: "first_name", label: "Their first name" },
  { key: "last_name", label: "Their last name" },
  { key: "email", label: "Their email" },
  { key: "phone", label: "Their phone" },
  { key: "license_number", label: "Their license number" },
  { key: "plan", label: "Their plan" },
] as const;
export type FieldTarget = (typeof FIELD_TARGETS)[number]["key"];

export const FORM_KINDS = { contact: "Contact form", welcome: "Welcome (onboarding) form", custom: "Form" } as const;
export type FormKind = keyof typeof FORM_KINDS;

/** The plan a Welcome form is for decides which accounts it sets up (R4 onboarding). */
export const WELCOME_ACCOUNTS = { google: "A Spiral NY Google account (email)", wordpress: "A SPiRALNY Cloud login (the website)" } as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional();

export const FieldSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "A field's key is lower-case letters, numbers and _"),
    type: z.enum(FIELD_TYPES.map((t) => t.key) as [FieldType, ...FieldType[]]),
    label: text(300),
    help: optionalText(300),
    required: z.boolean().default(false),
    options: z.array(text(120)).max(30).optional(),
    target: z.enum(FIELD_TARGETS.map((t) => t.key) as [FieldTarget, ...FieldTarget[]]).optional(),
  })
  .strict();
export type Field = z.infer<typeof FieldSchema>;

export const FormDefinitionSchema = z
  .object({
    title: text(120),
    intro: optionalText(1000),
    fields: z.array(FieldSchema).min(1).max(30),
    submitLabel: text(40).default("Send"),
    thanks: z.object({ title: text(120), body: optionalText(1000) }).strict(),
    /** Shown beside the texting consent (Twilio's A2P review asks for both on the form). */
    links: z
      .object({
        privacy: z.url({ protocol: /^https$/, error: "Use the page's full https:// address." }).max(300).optional(),
        terms: z.url({ protocol: /^https$/, error: "Use the page's full https:// address." }).max(300).optional(),
      })
      .strict()
      .optional(),
    /** Welcome forms: which accounts a sent form sets up once the team approves. */
    accounts: z.array(z.enum(["google", "wordpress"])).max(2).optional(),
  })
  .strict();
export type FormDefinition = z.infer<typeof FormDefinitionSchema>;

/** Problems a form can't be saved with, in words; empty when it's fine. */
export function formProblems(kind: FormKind, d: FormDefinition): string[] {
  const out: string[] = [];
  const keys = new Set<string>();
  for (const f of d.fields) {
    if (keys.has(f.key)) out.push(`Two fields use the key “${f.key}”.`);
    keys.add(f.key);
    if (f.type === "select" && !(f.options?.length ?? 0)) out.push(`“${f.label}” needs at least one choice.`);
    if (f.type !== "select" && f.options?.length) out.push(`Only “Choose one” fields have choices (“${f.label}”).`);
    if (f.type === "password" && kind !== "welcome") out.push("Only Welcome forms can ask for a password.");
    if (f.type === "sms_consent" && f.required) out.push("Texting consent can't be required: people must be able to send the form without it.");
    if (f.type === "password" && f.target) out.push("A password never goes on the lead's record.");
    if (f.type === "password" && !f.required) out.push("The password has to be required: their Google account can't be made without it.");
    if (f.target && !targetFits(f.type, f.target)) out.push(`“${f.label}” can't fill ${FIELD_TARGETS.find((t) => t.key === f.target)?.label.toLowerCase()}.`);
  }
  const targets = d.fields.map((f) => f.target).filter(Boolean);
  if (new Set(targets).size !== targets.length) out.push("Two fields fill the same thing on the lead's record.");
  if (!d.fields.some((f) => f.target === "email") && !d.fields.some((f) => f.target === "phone"))
    out.push("The form needs a field that fills their email or phone, so Spiral OS knows who sent it.");
  if (d.fields.filter((f) => f.type === "password").length > 1) out.push("A form can ask for one password.");
  if (d.fields.filter((f) => f.type === "sms_consent").length > 1) out.push("A form has one texting consent.");
  if (kind === "welcome" && d.accounts?.includes("google") && !d.fields.some((f) => f.type === "password"))
    out.push("A Welcome form that sets up a Google account needs a password field.");
  if (d.fields.some((f) => f.type === "password") && !d.accounts?.includes("google"))
    out.push("Only a form that sets up a Google account asks for a password (nothing else would use it).");
  if (kind !== "welcome" && d.accounts?.length) out.push("Only Welcome forms set up accounts.");
  return out;
}

export function targetFits(type: FieldType, target: FieldTarget): boolean {
  if (target === "email") return type === "email";
  if (target === "phone") return type === "phone";
  if (target === "plan") return type === "select" || type === "text";
  return type === "text";
}

/** Texting consent as Twilio's A2P rules ask: the brand, what it texts, STOP and HELP. */
export const DEFAULT_SMS_CONSENT =
  "Yes, SPiRALNY may text me about my inquiry and my application, including appointment reminders. Message frequency varies. Message and data rates may apply. Reply STOP to unsubscribe, HELP for help.";

/** spiralny.com's own policy pages (both checked live on 2026-12-03), shown beside the texting consent. */
export const SPIRAL_POLICY_LINKS = { privacy: "https://spiralny.com/privacy-policy/", terms: "https://spiralny.com/terms-of-use/" };

/** The four forms HighLevel hosted for Spiral NY, with its questions (Settings can change them). */
export const FORM_LIBRARY: { slug: string; name: string; kind: FormKind; definition: FormDefinition }[] = [
  {
    slug: "contact",
    name: "Contact form",
    kind: "contact",
    definition: {
      title: "Get in touch",
      intro: "Tell us how we can help and we'll get back to you.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true, target: "full_name" },
        { key: "email", type: "email", label: "Email", required: true, target: "email" },
        { key: "phone", type: "phone", label: "Phone", required: false, target: "phone" },
        { key: "message", type: "long_text", label: "How can we help you?", required: true },
        { key: "sms_consent", type: "sms_consent", label: DEFAULT_SMS_CONSENT, required: false },
      ],
      submitLabel: "Send",
      thanks: { title: "Thank you!", body: "We got your message and will be in touch soon." },
      links: SPIRAL_POLICY_LINKS,
    },
  },
  ...(
    [
      { slug: "welcome", name: "Welcome form", accounts: ["google", "wordpress"], password: true },
      // Referral agents get a SPiRALNY Cloud login only; they set its password from the welcome email.
      { slug: "welcome-referral", name: "Welcome Referral Agent form", accounts: ["wordpress"], password: false },
      { slug: "welcome-park-license", name: "Welcome Park License form", accounts: [], password: false },
    ] as const
  ).map((w) => ({
    slug: w.slug,
    name: w.name,
    kind: "welcome" as const,
    definition: {
      title: "Welcome to SPiRALNY",
      intro: "A few details to set you up. Your photo and bio go on your profile on spiralny.com.",
      fields: [
        { key: "first_name", type: "text" as const, label: "First name", required: true, target: "first_name" as const },
        { key: "last_name", type: "text" as const, label: "Last name", required: true, target: "last_name" as const },
        { key: "email", type: "email" as const, label: "Email", required: true, target: "email" as const },
        { key: "phone", type: "phone" as const, label: "Phone", required: true, target: "phone" as const },
        ...(w.password
          ? [
              {
                key: "password",
                type: "password" as const,
                label: "Create your password",
                help: "For your SPiRALNY email. At least 8 characters.",
                required: true,
              },
            ]
          : []),
        { key: "bio", type: "long_text" as const, label: "Your bio", required: true },
        { key: "photo", type: "photo" as const, label: "Upload your professional photo", required: true },
      ],
      submitLabel: "Send",
      thanks: { title: "Thank you!", body: "We'll set up your accounts and email you when they're ready." },
      accounts: [...w.accounts],
    },
  })),
];
