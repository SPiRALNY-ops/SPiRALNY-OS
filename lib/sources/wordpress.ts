/**
 * SPiRALNY Cloud logins on spiralny.com (WordPress REST API, plain fetch), authenticated with an
 * Application Password over HTTPS (Basic auth; WordPress 5.6+;
 * developer.wordpress.org/rest-api/using-the-rest-api/authentication/).
 *  - POST /wp-json/wp/v2/users  username, email, password (all required), first_name, last_name,
 *    name, roles (array of role keys) → 201 (developer.wordpress.org/rest-api/reference/users/).
 *    A taken username or email comes back as code "existing_user_login" / "existing_user_email"
 *    with HTTP 500 (wp_insert_user's errors carry no status), so the code decides, not the status.
 *  - GET /wp-json/wp/v2/users?search=<email>&context=edit  needs list_users; the search is a
 *    substring match, so the email is compared exactly here.
 * No REST call sends a password-reset email; people set their password at
 * /wp-login.php?action=lostpassword (wp_lostpassword_url()). Creating a user sends no email either.
 */
import { randomBytes } from "node:crypto";
import { HttpError, requestJson, type Fetch } from "./http";

const SERVICE = "WordPress (spiralny.com)";

export type WordPressConfig = { siteUrl: string; username: string; appPassword: string };
export type WordPressUser = { id: number; email?: string; username?: string };

/** A random password nobody sees (they set their own at the lost-password page). */
export const randomPassword = () => randomBytes(24).toString("base64url");

export function wordpress(fetchFn: Fetch, cfg: WordPressConfig) {
  const site = cfg.siteUrl.replace(/\/$/, "");
  if (!/^https:\/\//.test(site)) throw new Error("WordPress must be reached over https (Application Passwords need it).");
  const headers = { authorization: `Basic ${Buffer.from(`${cfg.username}:${cfg.appPassword.replace(/\s+/g, "")}`).toString("base64")}` };
  return {
    lostPasswordUrl: `${site}/wp-login.php?action=lostpassword`,

    async findByEmail(email: string): Promise<WordPressUser | null> {
      const list = await requestJson<WordPressUser[]>(fetchFn, `${site}/wp-json/wp/v2/users?search=${encodeURIComponent(email)}&context=edit&per_page=100`, {
        service: SERVICE,
        headers,
        redirects: "refuse",
      });
      if (!Array.isArray(list)) throw new Error(`${SERVICE} didn't answer with a list of logins.`);
      return list.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null;
    },

    /** Creates the login; "exists" when the username or email is already used. */
    async createUser(u: { username: string; email: string; firstName: string; lastName: string; role: string }): Promise<WordPressUser | "exists"> {
      try {
        const made = await requestJson<WordPressUser>(fetchFn, `${site}/wp-json/wp/v2/users`, {
          service: SERVICE,
          method: "POST",
          headers,
          redirects: "refuse",
          json: {
            username: u.username,
            email: u.email,
            password: randomPassword(),
            first_name: u.firstName,
            last_name: u.lastName,
            name: `${u.firstName} ${u.lastName}`.trim(),
            roles: [u.role],
          },
          retries: 0,
        });
        // Only a login WordPress just made has a number; anything else (a list, a page) is not one.
        if (Array.isArray(made) || typeof made?.id !== "number") throw new Error(`${SERVICE} didn't say it made the login.`);
        return made;
      } catch (error) {
        if (error instanceof HttpError && /"code"\s*:\s*"existing_user_(login|email)"/.test(error.body)) return "exists";
        // WP_REST_Users_Controller::check_role_update: a role the site doesn't have, or may not give.
        if (error instanceof HttpError && /"code"\s*:\s*"rest_(user_invalid_role|cannot_edit_roles)"/.test(error.body)) throw new WordPressRoleRefused(u.role);
        throw error;
      }
    },
  };
}

/** The site refused the role logins are made with: only a person can fix that (WORDPRESS_ROLE). */
export class WordPressRoleRefused extends Error {
  constructor(role: string) {
    super(`SPiRALNY Cloud won't give new logins the “${role}” role (the site doesn't have it, or this login may not give it). Set WORDPRESS_ROLE to a role it has, then try again.`);
  }
}

export type WordPress = ReturnType<typeof wordpress>;
