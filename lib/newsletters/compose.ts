/**
 * A newsletter as one lead gets it: their merge fields filled, the words in Spiral NY's branded
 * layout (the same one automations use: paragraphs, [Button](https://…) lines, links), and the
 * footer US law asks of marketing email (the postal address and an unsubscribe link).
 */
import { bodyToHtml, bodyToText } from "@/lib/automations/compose";
import type { Plan } from "@/lib/leads/types";
import { brandedEmailHtml, footerText, merge, type MergeContext } from "@/lib/messaging/render";

export type NewsletterLead = { full_name: string | null; email: string | null; phone: string | null; plan: Plan | null };
export type ComposedNewsletter = { subject: string; text: string; html: string };

export function composeNewsletter(
  words: { subject: string; body: string },
  lead: NewsletterLead,
  footer: { unsubscribeUrl: string | null; companyAddress: string; logoUrl: string | null },
): { ok: true; email: ComposedNewsletter } | { ok: false; error: string } {
  const ctx: MergeContext = { lead, sender: null };
  const subject = merge(words.subject, ctx);
  if (!subject.ok) return subject;
  const body = merge(words.body, ctx);
  if (!body.ok) return body;
  const f = { unsubscribeUrl: footer.unsubscribeUrl, companyAddress: footer.companyAddress };
  const text = bodyToText(body.text).trim();
  return {
    ok: true,
    email: {
      subject: subject.text.replace(/\s+/g, " ").trim(),
      text: `${text}\n\n--\n${footerText(f)}`,
      html: brandedEmailHtml({ bodyHtml: bodyToHtml(body.text), footer: f, logoUrl: footer.logoUrl, preheader: text.replace(/\s+/g, " ").slice(0, 120) }),
    },
  };
}

export const logoUrlFor = (appUrl: string | null) => (appUrl ? `${appUrl.replace(/\/$/, "")}/brand/spiralny-logo@2x.png` : null);
