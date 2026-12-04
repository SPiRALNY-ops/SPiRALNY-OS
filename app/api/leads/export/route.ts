import { connection } from "next/server";
import { canSee, getSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { csvCell } from "@/lib/highlevel/archive";
import { formatPhone } from "@/lib/leads/format";
import { parseLeadsParams } from "@/lib/leads/params";
import { exportRows, MATCHING_CAP, type ExportRow } from "@/lib/leads/queries";
import { LIST_SORTS, PLAN_LABELS, sourceLabel, stageLabel, type ListSort, type Plan } from "@/lib/leads/types";
import { readForm } from "@/lib/request-body";
import { todayIn } from "@/lib/analytics/range";

const HEAD = ["Name", "Email", "Phone", "Stage", "Plan", "Source", "State", "Assigned to", "Came in", "Last contacted", "In this stage since", "Tags"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Leads as a spreadsheet (CSV, opens in Excel and Google Sheets). GET: everything the list's filters
 * show, in its order (the same address as /leads). POST (form field `ids`): just the leads chosen.
 * Signed-in people who can see Leads; cells a spreadsheet would run as a formula are made text.
 */
export async function GET(request: Request) {
  const sp = Object.fromEntries(new URL(request.url).searchParams);
  const view = parseLeadsParams(sp);
  return answer({ filters: view.filters, sort: view.sort, ids: null });
}

export async function POST(request: Request) {
  // As many as the list can choose ("Choose all N that match" stops at MATCHING_CAP): 37 characters an id.
  const form = await readForm(request, MATCHING_CAP * 40 + 4096);
  if (typeof form === "string") return new Response("Send the leads to export.", { status: form === "too-large" ? 413 : 400 });
  const ids = String(form.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => UUID.test(s))
    .slice(0, MATCHING_CAP);
  if (!ids.length) return new Response("Choose some leads first.", { status: 400 });
  const sort = (LIST_SORTS.map((s) => s.key) as string[]).includes(String(form.get("sort"))) ? (String(form.get("sort")) as ListSort) : "newest";
  return answer({ filters: parseLeadsParams({}).filters, sort, ids });
}

async function answer(o: { filters: ReturnType<typeof parseLeadsParams>["filters"]; sort: ListSort; ids: string[] | null }) {
  await connection();
  const session = await getSession();
  if (session.status !== "signed-in") return new Response("Sign in to export leads.", { status: 401 });
  if (!canSee(session.user, "leads")) return new Response("Leads isn't open to this login.", { status: 403 });
  const rows = await exportRows(await getDb(), o, session.user.id);
  const tz = env().TIMEZONE;
  const day = (v: Date | string | null) => (v ? todayIn(tz, new Date(v)) : "");
  const line = (r: ExportRow) =>
    [
      r.full_name,
      r.email,
      r.phone ? formatPhone(r.phone) : null,
      stageLabel(r.stage),
      r.plan ? (PLAN_LABELS[r.plan as Plan] ?? r.plan) : null,
      r.source ? sourceLabel(r.source) : null,
      r.state,
      r.assigned,
      day(r.first_seen_at),
      day(r.last_contacted_at),
      day(r.stage_changed_at),
      r.tags,
    ]
      .map(csvCell)
      .join(",");
  // A byte-order mark so Excel reads the names' accents as UTF-8.
  const body = `﻿${[HEAD.join(","), ...rows.map(line)].join("\r\n")}\r\n`;
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="spiral-leads-${todayIn(tz)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
