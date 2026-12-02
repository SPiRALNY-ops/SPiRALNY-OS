import "server-only";
/**
 * What every Leads Server Action does first: check the signed-in user (anyone can POST to an
 * action, so the page hiding a button is not a safeguard) and parse the input; then make the
 * change and re-render the page (refresh: Leads is read fresh, never cached).
 */
import { refresh } from "next/cache";
import type { z } from "zod";
import { canSee, requireUser, type User } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import type { ActionResult } from "./types";

export async function leadsUser(): Promise<User> {
  const user = await requireUser();
  if (!canSee(user, "leads")) throw new Error("Leads isn't open to this login.");
  return user;
}

type Parsed<T> = { ok: true; data: T } | { ok: false; error: string };
export function parse<T>(schema: z.ZodType<T>, input: unknown): Parsed<T> {
  const r = schema.safeParse(input);
  return r.success ? { ok: true, data: r.data } : { ok: false, error: r.error.issues[0]?.message ?? "Something in that wasn't right." };
}

/** Checks the user and the input, runs the change, re-renders the page. */
export async function run<T, R extends ActionResult<object>>(
  schema: z.ZodType<T>,
  input: unknown,
  fn: (db: Awaited<ReturnType<typeof getDb>>, actorId: string, data: T) => Promise<R>,
): Promise<R | { ok: false; error: string }> {
  const user = await leadsUser();
  const parsed = parse(schema, input);
  if (!parsed.ok) return parsed;
  const result = await fn(await getDb(), user.id, parsed.data);
  refresh();
  return result;
}
