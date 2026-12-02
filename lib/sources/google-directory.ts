/**
 * Google Workspace accounts for new agents (Admin SDK Directory API, plain fetch). Spiral OS's
 * provisioning service account holds an admin role of its own (Users: Create; Groups), assigned in
 * the Admin console, and calls without acting as anyone: Google's documented path for "creating
 * Google Workspace users" (developers.google.com/workspace/guides/create-credentials). Never a super admin.
 *
 * Endpoints and fields from the Directory API reference and discovery document
 * (developers.google.com/workspace/admin/directory/reference/rest/v1):
 *  - users.get     GET  admin/directory/v1/users/{userKey}            (scope admin.directory.user.readonly)
 *  - users.insert  POST admin/directory/v1/users                      (scope admin.directory.user)
 *      primaryEmail, name.givenName/familyName (≤ 40 characters each, the Limits page), password +
 *      hashFunction "crypt" ($6$ SHA-512), changePasswordAtNextLogin, emails[] (type home), phones[]
 *      (type work), recoveryEmail, recoveryPhone (E.164), orgUnitPath.
 *  - members.hasMember GET admin/directory/v1/groups/{groupKey}/hasMember/{memberKey}
 *  - members.insert POST admin/directory/v1/groups/{groupKey}/members  {email, role: "MEMBER"}
 *      (scope admin.directory.group.member)
 * Creates are never retried on their own (a lost reply could otherwise make a second request); the
 * caller checks with users.get / hasMember first, and a 409 means it's already there.
 */
import { HttpError, requestJson, type Fetch } from "./http";
import type { TokenSource } from "./google-service-account";

export const DIRECTORY_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.user",
  "https://www.googleapis.com/auth/admin.directory.group.member",
];

const BASE = "https://admin.googleapis.com/admin/directory/v1";
const SERVICE = "Google Workspace";

export type NewUser = {
  primaryEmail: string;
  givenName: string;
  familyName: string;
  /** A "$6$…" SHA-512 crypt hash, never the password itself. */
  passwordCrypt: string;
  personalEmail: string | null;
  /** E.164. */
  phone: string | null;
  orgUnitPath: string | null;
};

export type DirectoryUser = { id: string; primaryEmail: string };

/** Google's name limit (≤ 40) and allowed characters: letters, numbers, spaces, - / . and '. */
export function directoryName(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} \-/.']/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}

export function googleDirectory(fetchFn: Fetch, tokens: TokenSource) {
  const auth = async () => ({ authorization: `Bearer ${await tokens.token()}` });
  return {
    /** The account with this address, or null when there's none. */
    async getUser(email: string): Promise<DirectoryUser | null> {
      try {
        return await requestJson<DirectoryUser>(fetchFn, `${BASE}/users/${encodeURIComponent(email)}?projection=basic`, { service: SERVICE, headers: await auth() });
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) return null;
        throw error;
      }
    },

    /** Creates the account; "exists" when the address is already taken (HTTP 409). */
    async insertUser(u: NewUser): Promise<DirectoryUser | "exists"> {
      const body = {
        primaryEmail: u.primaryEmail,
        name: { givenName: directoryName(u.givenName), familyName: directoryName(u.familyName) },
        password: u.passwordCrypt,
        hashFunction: "crypt",
        changePasswordAtNextLogin: false,
        ...(u.personalEmail ? { emails: [{ address: u.personalEmail, type: "home" }], recoveryEmail: u.personalEmail } : {}),
        ...(u.phone ? { phones: [{ value: u.phone, type: "work" }], recoveryPhone: u.phone } : {}),
        ...(u.orgUnitPath ? { orgUnitPath: u.orgUnitPath } : {}),
      };
      try {
        return await requestJson<DirectoryUser>(fetchFn, `${BASE}/users`, { service: SERVICE, method: "POST", headers: await auth(), json: body, retries: 0 });
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) return "exists";
        throw error;
      }
    },

    async isMember(groupKey: string, email: string): Promise<boolean> {
      const r = await requestJson<{ isMember?: boolean }>(fetchFn, `${BASE}/groups/${encodeURIComponent(groupKey)}/hasMember/${encodeURIComponent(email)}`, {
        service: SERVICE,
        headers: await auth(),
      });
      return r.isMember === true;
    },

    /** Adds them to the group; "exists" when they're already in it (HTTP 409). */
    async addMember(groupKey: string, email: string): Promise<"added" | "exists"> {
      try {
        await requestJson(fetchFn, `${BASE}/groups/${encodeURIComponent(groupKey)}/members`, {
          service: SERVICE,
          method: "POST",
          headers: await auth(),
          json: { email, role: "MEMBER" },
          retries: 0,
        });
        return "added";
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) return "exists";
        throw error;
      }
    },
  };
}

export type GoogleDirectory = ReturnType<typeof googleDirectory>;
