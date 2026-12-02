"use server";

/**
 * Changing Spiral OS's public forms (their questions and wording) and pausing one. Marcel's and
 * OpsLabs' call: the contact form is on the website, and Welcome forms set up accounts.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { saveForm } from "@/lib/forms/store";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";

const Input = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,59}$/),
  name: z.string().max(80),
  status: z.enum(["active", "paused"]),
  // Checked in full by saveForm (FormDefinitionSchema + formProblems).
  definition: z.unknown(),
});

export async function saveFormAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "opslabs") return { ok: false, error: "Only Marcel or OpsLabs can change forms." };
  const p = parse(Input, input);
  if (!p.ok) return p;
  const r = await saveForm(await getDb(), p.data.slug, p.data, user.id);
  if (r.ok) refresh();
  return r;
}
