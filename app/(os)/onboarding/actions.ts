"use server";

/**
 * The team's decisions on new agents: approve (Spiral OS then sets up their accounts), decline,
 * and try again once a problem is fixed. Anyone on the team may approve: it's their call who joins.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";
import { kickOnboarding } from "@/lib/onboarding/server";
import { approveOnboarding, declineOnboarding, retryOnboarding } from "@/lib/onboarding/store";

const Id = z.object({ id: z.uuid() });
const WithEmail = Id.extend({ googleEmail: z.string().trim().max(120).nullable().optional() });

export async function approveAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  const p = parse(WithEmail, input);
  if (!p.ok) return p;
  const r = await approveOnboarding(await getDb(), p.data.id, { googleEmail: p.data.googleEmail ?? null }, user.id, env().GOOGLE_WORKSPACE_DOMAIN);
  if (r.ok) kickOnboarding();
  refresh();
  return r;
}

export async function declineAction(input: unknown): Promise<ActionResult<{ made: string[] }>> {
  const user = await requireUser();
  const p = parse(Id, input);
  if (!p.ok) return p;
  const r = await declineOnboarding(await getDb(), p.data.id, user.id);
  refresh();
  return r;
}

export async function retryAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  const p = parse(WithEmail, input);
  if (!p.ok) return p;
  const r = await retryOnboarding(await getDb(), p.data.id, { googleEmail: p.data.googleEmail ?? null }, user.id, env().GOOGLE_WORKSPACE_DOMAIN);
  if (r.ok) kickOnboarding();
  refresh();
  return r;
}
