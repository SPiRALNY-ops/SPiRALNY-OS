/**
 * Phone numbers in the two shapes Spiral OS uses:
 *  - people.phone: digits only, US numbers as 10 digits without +1 (how forms and Leads store them);
 *  - E.164 ("+19175550134"): what Twilio sends and expects, and how opt-outs are keyed.
 * Every boundary with Twilio, HighLevel or the opt-out list converts here, so "(917) 555-0134",
 * "+1 917 555 0134" and "9175550134" are always the same person.
 */

/** A US number is 10 digits with an area code and exchange that don't start with 0 or 1. */
const US_10 = /^[2-9]\d{2}[2-9]\d{6}$/;
/** E.164: a +, a country code that doesn't start with 0, at most 15 digits in all. */
const E164 = /^\+[1-9]\d{6,14}$/;

export function isE164(value: string): boolean {
  return E164.test(value);
}

/**
 * Anything a person or a system typed, or a stored people.phone, as E.164; null when it can't be
 * a real number. Ten digits are a US number; anything else must already carry its country code.
 */
export function toE164(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (US_10.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return US_10.test(digits.slice(1)) ? `+${digits}` : null;
  // Not a US number: only accept it when it plainly carries a country code.
  const international = trimmed.startsWith("+") || trimmed.startsWith("00") ? digits.replace(/^00/, "") : null;
  if (international && !international.startsWith("1")) {
    const e164 = `+${international}`;
    return isE164(e164) ? e164 : null;
  }
  return null;
}

/** E.164 as people.phone stores it: 10 digits for a US number, otherwise the digits with the country code. */
export function toStoredPhone(e164: string): string {
  return e164.startsWith("+1") && e164.length === 12 ? e164.slice(2) : e164.replace(/^\+/, "");
}

/** A search typed as a phone number: digits, with spaces, dashes, dots, parentheses or a leading + (no letters, no @). */
const TYPED_AS_NUMBER = /^\+?[\d\s().-]+$/;

/**
 * The digits of a number typed into a search, as people.phone holds them: a US number keeps its 10
 * digits (`toStoredPhone`), so "+1 (917) 555-0123" and "1-917-555-0123" lose the country code.
 * Only for a search that is a number written any way: an email or a name with digits in it
 * ("jonah888@gmail.com") is "" (no phone search), so its digits never match someone's phone.
 * Fewer than 3 digits: "" too.
 */
export function searchDigits(q: string): string {
  const typed = q.trim();
  if (!TYPED_AS_NUMBER.test(typed)) return "";
  const digits = typed.replace(/\D/g, "");
  if (digits.length < 3) return "";
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

/** "(917) 555-0134" for a US number, "+44 7911 123456"-style digits otherwise. */
export function formatE164(e164: string): string {
  if (e164.startsWith("+1") && e164.length === 12) {
    const d = e164.slice(2);
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  }
  return e164;
}

/** Short codes (5-6 digits) and US toll-free numbers send automated texts, never a person writing to Spiral NY. */
export function isAutomatedSender(from: string): boolean {
  const digits = from.replace(/\D/g, "");
  if (digits.length >= 4 && digits.length <= 6) return true;
  const us = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return us.length === 10 && /^8(00|33|44|55|66|77|88)/.test(us);
}

/**
 * Why someone can't be texted, in the same words everywhere (the composer, "Try it on a lead", an
 * automation's step log): no number at all, or one that isn't a full US mobile number.
 */
export function cantText(phone: string | null | undefined): string {
  return phone?.trim() ? "their number can't get texts (it isn't a full US number)" : "they have no mobile number";
}
