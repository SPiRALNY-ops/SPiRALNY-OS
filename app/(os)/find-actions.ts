"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { formatPhone } from "@/lib/leads/format";
import { searchDigits } from "@/lib/phone";
import { stageLabel, type Stage } from "@/lib/leads/types";

export type FoundLead = { id: string; name: string; detail: string; stage: Stage };

/** The words as a LIKE pattern's literal text. */
const escapeLike = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Best matches first: a name that starts with the words ($3), a word in the name that does ($4), an
 * email that does; a lead with a name before one without (no name is never "first").
 */
const RANK = `coalesce(full_name ilike $3, false) desc, coalesce(full_name ilike $4, false) desc, coalesce(email ilike $3, false) desc, (full_name is not null) desc`;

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
  const digits = searchDigits(q);
  const like = `%${escapeLike(q)}%`;
  const rows = await (await getDb()).query<{ id: string; full_name: string | null; email: string | null; phone: string | null; stage: Stage }>(
    `select id, full_name, email, phone, stage from spiral.people
      where removed_at is null and origin <> 'lead_sheet'
        and (full_name ilike $1 or email ilike $1 or ($2 <> '' and phone like $2))
      order by ${RANK}, updated_at desc
      limit 8`,
    [like, digits ? `%${digits}%` : "", `${escapeLike(q)}%`, `% ${escapeLike(q)}%`],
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
