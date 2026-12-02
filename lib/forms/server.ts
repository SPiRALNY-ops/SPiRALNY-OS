/** Forms on this server: the library made once per start, and the key that signs links and times. */
import "server-only";
import { parseKey } from "@/lib/crypto";
import type { Db } from "@/lib/db/types";
import { env } from "@/lib/env";
import { syncForms } from "./store";

const holder = globalThis as unknown as { __spiralFormsSynced?: Promise<unknown> };

export function ensureForms(db: Db): Promise<unknown> {
  holder.__spiralFormsSynced ??= syncForms(db).catch((error) => {
    holder.__spiralFormsSynced = undefined;
    throw error;
  });
  return holder.__spiralFormsSynced;
}

/** The key behind Welcome links and the time trap; null when APP_ENCRYPTION_KEY isn't set. */
export function formKey(): Buffer | null {
  try {
    return parseKey(env().APP_ENCRYPTION_KEY);
  } catch {
    return null;
  }
}

/** The public address of a form ("https://os.spiralny.com/f/contact"). */
export function formUrl(slug: string, extra = ""): string | null {
  const base = env().APP_URL?.replace(/\/$/, "");
  return base ? `${base}/f/${slug}${extra}` : null;
}
