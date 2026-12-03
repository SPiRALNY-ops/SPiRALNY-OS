"use server";

/** Ticking the cutover's outside steps (who and when are kept), and the date of HighLevel's last marketing email. */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { MANUAL_IDS, updateCutover } from "@/lib/cutover/status";
import { getDb } from "@/lib/db";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";

export async function tickCutoverAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "opslabs") return { ok: false, error: "Only Marcel or OpsLabs can tick the cutover's steps." };
  const p = parse(z.object({ id: z.enum(MANUAL_IDS), done: z.boolean() }), input);
  if (!p.ok) return p;
  await updateCutover(await getDb(), user.id, (state) => {
    const ticks = { ...state.ticks };
    if (p.data.done) ticks[p.data.id] = { at: new Date().toISOString(), by: user.name ?? user.email };
    else delete ticks[p.data.id];
    return { ...state, ticks };
  });
  refresh();
  return { ok: true };
}

export async function setLastMarketingAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "opslabs") return { ok: false, error: "Only Marcel or OpsLabs can change this." };
  const p = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }), input);
  if (!p.ok) return p;
  if (p.data.date && Date.parse(`${p.data.date}T12:00:00Z`) > Date.now() + 86_400_000) return { ok: false, error: "That date hasn't happened yet." };
  await updateCutover(await getDb(), user.id, (state) => ({ ...state, lastHighLevelMarketing: p.data.date ? `${p.data.date}T12:00:00.000Z` : null }));
  refresh();
  return { ok: true };
}
