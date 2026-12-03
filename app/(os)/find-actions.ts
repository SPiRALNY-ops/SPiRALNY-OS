"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { formatPhone } from "@/lib/leads/format";
import { stageLabel, type Stage } from "@/lib/leads/types";

export type FoundLead = { id: string; name: string; detail: string; stage: Stage };

/**
 * Quick find (⌘K): leads on the board whose name, email or phone has the words, best matches first
 * (a name that starts with them, then the most recently changed). Signed-in people only.
 */
export async function findLeads(input: unknown): Promise<{ ok: true; leads: FoundLead[] } | { ok: false; error: string }> {
  await requireUser();
  const p = z.object({ q: z.string().trim().max(80) }).safeParse(input);
  if (!p.success) return { ok: false, error: "That search is too long." };
  const q = p.data.q;
  if (q.length < 2) return { ok: true, leads: [] };
  const digits = q.replace(/\D/g, "");
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await (await getDb()).query<{ id: string; full_name: string | null; email: string | null; phone: string | null; stage: Stage }>(
    `select id, full_name, email, phone, stage from spiral.people
      where removed_at is null and origin <> 'lead_sheet'
        and (full_name ilike $1 or email ilike $1 or ($2 <> '' and phone like $2))
      order by (full_name ilike $3) desc, (email ilike $3) desc, updated_at desc
      limit 8`,
    [like, digits.length >= 3 ? `%${digits}%` : "", `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
  );
  return {
    ok: true,
    leads: rows.map((r) => ({
      id: r.id,
      name: r.full_name ?? r.email ?? (r.phone ? formatPhone(r.phone) : "Unnamed lead"),
      detail: [r.full_name ? r.email : null, r.phone ? formatPhone(r.phone) : null, stageLabel(r.stage)].filter(Boolean).join(", "),
      stage: r.stage,
    })),
  };
}
