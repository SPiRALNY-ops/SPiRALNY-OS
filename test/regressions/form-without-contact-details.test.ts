/**
 * formProblems only asks that some field *fills* their email or phone, not that one is required.
 * Marcel can make the contact form's email optional (its phone already is); someone who then leaves
 * both blank passes checkAnswers, submitEntry finds no person (upsertPerson returns null) and
 * answers "unknown_person", which the route words as "This link is no longer valid. Ask Spiral NY
 * for a new one." (410) on a form that has no link: their message is dropped and they can't tell why.
 */
import { expect, it } from "vitest";
import { checkAnswers, NO_CONTACT } from "@/lib/forms/answers";
import { FORM_LIBRARY, formProblems } from "@/lib/forms/definition";

it("a form that can arrive with no email and no phone either can't be saved or tells the person what's missing", () => {
  const contact = FORM_LIBRARY.find((f) => f.slug === "contact")!.definition;
  const edited = { ...contact, fields: contact.fields.map((f) => (f.key === "email" ? { ...f, required: false } : f)) };
  const savable = formProblems("contact", edited).length === 0;
  // As the route and the page check it (every form but a Welcome form needs one of them).
  const answers = checkAnswers(edited, { full_name: "Jane Roe", message: "Please call me about the 100% plan" }, { needsContact: true });
  // Either the editor refuses this form, or the person is told to give an email or phone.
  expect(savable && answers.ok).toBe(false);
  expect(answers).toEqual({ ok: false, errors: { email: NO_CONTACT } });
  // A phone alone is enough.
  expect(checkAnswers(edited, { full_name: "Jane Roe", phone: "(917) 555-0123", message: "Hi" }, { needsContact: true }).ok).toBe(true);
});
