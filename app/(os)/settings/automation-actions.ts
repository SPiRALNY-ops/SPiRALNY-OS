"use server";

/**
 * Switching automations Off, to Test or On (Marcel's and OpsLabs' call: On sends to real leads).
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { setMode } from "@/lib/automations/engine";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";

const Input = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), mode: z.enum(["off", "test", "on"]) });

export async function setAutomationMode(input: unknown): Promise<ActionResult<{ canceled: number }>> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "opslabs") return { ok: false, error: "Only Marcel or OpsLabs can switch automations." };
  const p = parse(Input, input);
  if (!p.ok) return p;
  const r = await setMode(await getDb(), p.data.key, p.data.mode, user.id);
  refresh();
  return r;
}
