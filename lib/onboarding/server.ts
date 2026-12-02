/**
 * Onboarding on this server: its connections from the environment (each one optional; what's
 * missing is said on the Onboarding page), the tick the scheduler runs every minute, and a nudge
 * right after someone approves, so the agent doesn't wait for the next minute.
 */
import "server-only";
import { after } from "next/server";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { formKey } from "@/lib/forms/server";
import { appUrl } from "@/lib/messaging/server";
import { DIRECTORY_SCOPES, googleDirectory } from "@/lib/sources/google-directory";
import { parseServiceAccountKey, serviceAccountTokens } from "@/lib/sources/google-service-account";
import { wordpress } from "@/lib/sources/wordpress";
import { runOnboardings, type OnboardingDeps, type RunResult } from "./run";
import { forgetOldPasswords } from "./store";

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export type Connections = { google: boolean; wordpress: boolean; groups: string[]; notify: string[]; domain: string };

export function connections(): Connections {
  const e = env();
  return {
    google: Boolean(parseServiceAccountKey(e.PROVISIONING_SERVICE_ACCOUNT_KEY)),
    wordpress: Boolean(e.WORDPRESS_USER && e.WORDPRESS_APP_PASSWORD && /^https:\/\//.test(e.WORDPRESS_URL)),
    groups: list(e.ONBOARDING_GROUPS),
    notify: list(e.ONBOARDING_NOTIFY),
    domain: e.GOOGLE_WORKSPACE_DOMAIN,
  };
}

export async function onboardingDeps(): Promise<OnboardingDeps> {
  const e = env();
  const key = parseServiceAccountKey(e.PROVISIONING_SERVICE_ACCOUNT_KEY);
  const c = connections();
  return {
    db: await getDb(),
    key: formKey(),
    directory: key ? googleDirectory(fetch, serviceAccountTokens({ fetch, key, scopes: DIRECTORY_SCOPES })) : null,
    wordpress: c.wordpress ? wordpress(fetch, { siteUrl: e.WORDPRESS_URL, username: e.WORDPRESS_USER!, appPassword: e.WORDPRESS_APP_PASSWORD! }) : null,
    groups: c.groups,
    orgUnit: e.ONBOARDING_ORG_UNIT ?? null,
    notify: c.notify,
    mailFrom: e.MAIL_SENDER,
    appUrl: appUrl(),
    cloudUrl: e.CLOUD_URL,
    wordpressRole: e.WORDPRESS_ROLE,
  };
}

export async function onboardingTick(): Promise<RunResult & { forgotten: number }> {
  const deps = await onboardingDeps();
  const forgotten = await forgetOldPasswords(deps.db);
  return { ...(await runOnboardings(deps)), forgotten };
}

/** Right after an approval: start now, once the response has gone. */
export function kickOnboarding() {
  after(async () => {
    try {
      await onboardingTick();
    } catch (error) {
      console.error("[onboarding] run failed", error instanceof Error ? error.message : error);
    }
  });
}
