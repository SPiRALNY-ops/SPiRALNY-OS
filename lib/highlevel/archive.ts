/**
 * The HighLevel archive as a spreadsheet (CSV, opens in Excel, Numbers and Google Sheets): every
 * contact as last read, whether they came across to Leads and why, their opt-outs and their custom
 * fields. Written a page at a time, so 66,000 rows never sit in memory at once.
 */
import type { Db } from "@/lib/db/types";
import { formatE164 } from "@/lib/phone";
import { REASONS, type Reason } from "./rules";

/**
 * One spreadsheet cell. Quotes when needed, and a value a spreadsheet would run as a formula
 * (starting with = + - @ or a tab) is prefixed with ' so it shows as text.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = Array.isArray(v) ? v.join("; ") : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const BASE = ["HighLevel id", "Name", "Email", "Phone", "Tags", "Source", "State", "Opted out of", "Added to HighLevel", "Last activity", "In Spiral OS Leads", "Why"];
const OPT_OUT_WORDS: Record<string, string> = { email: "email", sms: "texts", call: "calls" };
const day = (v: Date | string | null) => (v ? new Date(v).toISOString().slice(0, 10) : "");

export function archiveCsv(db: Pick<Db, "query">, pageSize = 2000): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let fields: string[] | null = null;
  let after = "";
  return new ReadableStream({
    async pull(controller) {
      try {
        if (!fields) {
          fields = (await db.query<{ k: string }>("select distinct jsonb_object_keys(fields) as k from spiral.highlevel_contacts order by 1")).map((r) => r.k);
          // A byte-order mark, so Excel reads the names' accents right.
          controller.enqueue(enc.encode(`﻿${[...BASE, ...fields].map(csvCell).join(",")}\r\n`));
        }
        const rows = await db.query<{
          contact_id: string;
          full_name: string | null;
          email: string | null;
          phone: string | null;
          tags: string[];
          source: string | null;
          state: string | null;
          opted_out: string[];
          date_added: Date | null;
          last_activity: Date | null;
          person_id: string | null;
          reasons: Reason[];
          fields: Record<string, string>;
        }>("select * from spiral.highlevel_contacts where contact_id > $1 order by contact_id limit $2", [after, pageSize]);
        if (!rows.length) return controller.close();
        let out = "";
        for (const r of rows) {
          const cells = [
            r.contact_id,
            r.full_name,
            r.email,
            r.phone ? formatE164(r.phone) : null, // "(917) 555-0101": readable, and never mistaken for a formula
            r.tags,
            r.source,
            r.state,
            r.opted_out.map((c) => OPT_OUT_WORDS[c] ?? c),
            day(r.date_added),
            day(r.last_activity),
            r.person_id ? "Yes" : "No",
            r.reasons.map((x) => REASONS[x] ?? x),
            ...fields.map((f) => r.fields?.[f] ?? ""),
          ];
          out += `${cells.map(csvCell).join(",")}\r\n`;
        }
        controller.enqueue(enc.encode(out));
        after = rows[rows.length - 1].contact_id;
        if (rows.length < pageSize) controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });
}
