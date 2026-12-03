/**
 * Who really sent an email, from the receiving server's own verdict. Anyone can write any From
 * address, so a From line alone proves nothing; Gmail checks DKIM, SPF and DMARC on arrival and puts
 * the result at the top of the message as `Authentication-Results: mx.google.com; ...` (RFC 8601,
 * https://datatracker.ietf.org/doc/html/rfc8601). Only that first header is read: a sender can put
 * a made-up one lower down, and Gmail's own is always added above everything the sender wrote.
 */

export type MailHeaders = { name: string; value: string }[];

/** The verdicts one Authentication-Results header gives, by method. */
export type AuthVerdict = {
  /** Domains with a passing DKIM signature (from header.d or header.i). */
  dkim: string[];
  /** The envelope sender's domain when SPF passed. */
  spf: string | null;
  /** The From domain when DMARC passed. */
  dmarc: string | null;
};

const lower = (s: string) => s.trim().toLowerCase();
const domainOf = (s: string) => lower(s.includes("@") ? s.slice(s.lastIndexOf("@") + 1) : s).replace(/[>\s]+$/, "");

/** The bare address in a From line ("Spiral NY <info@spiralny.com>" → "info@spiralny.com"). */
export function addressOf(from: string | undefined | null): string | null {
  if (!from) return null;
  const angle = from.match(/<([^<>\s]+@[^<>\s]+)>/);
  const bare = angle?.[1] ?? from.match(/[^\s<>"(),;:]+@[^\s<>"(),;:]+/)?.[0];
  return bare ? lower(bare) : null;
}

const header = (headers: MailHeaders, name: string) => headers.filter((h) => h.name.toLowerCase() === name);

/**
 * The receiving server's verdict: the first Authentication-Results header, and only when Gmail
 * (`authservId`) wrote it. Null when the message has none, or the first one is someone else's.
 */
export function receivedVerdict(headers: MailHeaders, authservId = "mx.google.com"): AuthVerdict | null {
  const first = header(headers, "authentication-results")[0]?.value;
  if (!first) return null;
  // Comments can hold anything ("(google.com: domain of ... designates ...)"): drop them first.
  let text = first.replace(/\r?\n[ \t]+/g, " ");
  for (let i = 0; i < 5 && /\([^()]*\)/.test(text); i++) text = text.replace(/\([^()]*\)/g, " ");
  const [id, ...results] = text.split(";");
  if (lower(id).split(/\s+/)[0] !== authservId) return null;
  const verdict: AuthVerdict = { dkim: [], spf: null, dmarc: null };
  for (const r of results) {
    const tokens = r.trim().split(/\s+/).filter(Boolean);
    const m = tokens[0]?.match(/^([a-z0-9-]+)=([a-z]+)$/i);
    if (!m || lower(m[2]) !== "pass") continue;
    const props = new Map(
      tokens.slice(1).flatMap((t) => {
        const eq = t.indexOf("=");
        return eq > 0 ? [[lower(t.slice(0, eq)), t.slice(eq + 1).replace(/^"|"$/g, "")] as const] : [];
      }),
    );
    const method = lower(m[1]);
    if (method === "dkim") {
      const d = props.get("header.d") ?? props.get("header.i");
      if (d) verdict.dkim.push(domainOf(d));
    } else if (method === "spf") {
      const s = props.get("smtp.mailfrom") ?? props.get("smtp.helo");
      if (s) verdict.spf = domainOf(s);
    } else if (method === "dmarc") {
      const f = props.get("header.from");
      if (f) verdict.dmarc = domainOf(f);
    }
  }
  return verdict;
}

/** Same organisation, DMARC's relaxed way: equal, or one a subdomain of the other (never a bare "com"). */
const aligned = (a: string, b: string) =>
  a === b || (b.includes(".") && a.endsWith(`.${b}`)) || (a.includes(".") && b.endsWith(`.${a}`));

/** Whether an address belongs to the allowed senders (a whole domain, or one exact address). */
export function allowedSender(address: string, allowed: string[]): boolean {
  const domain = domainOf(address);
  return allowed.some((a) => {
    const rule = lower(a);
    if (!rule) return false;
    return rule.includes("@") ? rule === address : domain === rule || domain.endsWith(`.${rule}`);
  });
}

/**
 * True only when the From address is one of `allowed` and Gmail confirmed the mail really came from
 * that domain: DMARC passed for it, or a DKIM signature or SPF passed for a domain aligned with it.
 */
export function verifiedSender(headers: MailHeaders, allowed: string[]): { from: string | null; verified: boolean } {
  const from = addressOf(header(headers, "from")[0]?.value);
  if (!from || !allowedSender(from, allowed)) return { from, verified: false };
  const v = receivedVerdict(headers);
  if (!v) return { from, verified: false };
  const domain = domainOf(from);
  const verified = v.dmarc === domain || v.dkim.some((d) => aligned(d, domain)) || (v.spf !== null && aligned(v.spf, domain));
  return { from, verified };
}
