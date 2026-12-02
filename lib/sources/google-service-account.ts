/**
 * Google service account with domain-wide delegation: Spiral OS acts as one Spiral NY mailbox
 * (info@) with only the scopes the Workspace admin granted it. The JWT bearer flow from
 * https://developers.google.com/identity/protocols/oauth2/service-account ("HTTP/REST"):
 *  - header {"alg":"RS256","typ":"JWT","kid":<key id>};
 *  - claims iss (the service account's email), scope (space-delimited), aud
 *    "https://oauth2.googleapis.com/token", iat, exp (at most an hour later), sub (the mailbox);
 *  - POST https://oauth2.googleapis.com/token, form grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer
 *    and assertion=<the signed JWT>; the answer has access_token and expires_in.
 * A token is reused until a minute before it expires.
 */
import { createSign } from "node:crypto";
import { HttpError, requestJson, type Fetch } from "./http";

export const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type ServiceAccountKey = { client_email: string; private_key: string; private_key_id?: string };

/** The key as pasted into the environment: the JSON file's text, or base64 of it. */
export function parseServiceAccountKey(value: string | undefined): ServiceAccountKey | null {
  if (!value) return null;
  const text = value.trim().startsWith("{") ? value : Buffer.from(value, "base64").toString("utf8");
  try {
    const key = JSON.parse(text) as Partial<ServiceAccountKey> & { type?: string };
    if (key.type !== "service_account" || !key.client_email || !key.private_key?.includes("PRIVATE KEY")) return null;
    return { client_email: key.client_email, private_key: key.private_key, private_key_id: key.private_key_id };
  } catch {
    return null;
  }
}

const b64url = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** `sub` is the user to act as (domain-wide delegation); without it the service account acts as itself. */
export function signJwt(key: ServiceAccountKey, claims: { scope: string; sub?: string }, nowSeconds: number): string {
  const header = { alg: "RS256", typ: "JWT", ...(key.private_key_id ? { kid: key.private_key_id } : {}) };
  const body = {
    iss: key.client_email,
    scope: claims.scope,
    aud: TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
    ...(claims.sub ? { sub: claims.sub } : {}),
  };
  const unsigned = `${b64url(header)}.${b64url(body)}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key).toString("base64url");
  return `${unsigned}.${signature}`;
}

/** Google said the delegation isn't set up (or not for these scopes): an admin has to fix it. */
export class DelegationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DelegationError";
  }
}

export type TokenSource = { token(): Promise<string> };

export function serviceAccountTokens(opts: {
  fetch: Fetch;
  key: ServiceAccountKey;
  scopes: string[];
  /** The user to act as; omit for a service account with an admin role of its own (Directory API). */
  subject?: string;
  now?: () => number;
}): TokenSource {
  const now = opts.now ?? Date.now;
  let cached: { token: string; expiresAt: number } | null = null;
  let inFlight: Promise<string> | null = null;
  return {
    async token() {
      if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
      inFlight ??= (async () => {
        try {
          const assertion = signJwt(opts.key, { scope: opts.scopes.join(" "), sub: opts.subject }, Math.floor(now() / 1000));
          const res = await requestJson<{ access_token: string; expires_in: number }>(opts.fetch, TOKEN_URL, {
            service: "Google sign-in",
            method: "POST",
            form: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion },
            retries: 2,
          });
          cached = { token: res.access_token, expiresAt: now() + res.expires_in * 1000 };
          return res.access_token;
        } catch (error) {
          if (error instanceof HttpError && /unauthorized_client|access_denied/.test(error.body)) {
            throw new DelegationError(
              opts.subject
                ? `Google refused to let Spiral OS act as ${opts.subject}: the service account's domain-wide delegation isn't set up for these scopes in the Workspace Admin console.`
                : "Google refused the service account: it needs its admin role in the Workspace Admin console (Account, Admin roles).",
            );
          }
          throw error;
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    },
  };
}
