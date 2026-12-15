"use server";

/**
 * Switching automations Off, to Test or On (Marcel's and OpsLabs' call: On sends to real leads).
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { archiveAutomation, createAutomation, discardDraft, publishDraft, saveDraft } from "@/lib/automations/builder";
import { DefinitionSchema } from "@/lib/automations/definition";
import { dryRun, type DryRun } from "@/lib/automations/dry-run";
import { automationFiles } from "@/lib/automations/files";
import { automationRuns, labelRuns, type LabeledRun } from "@/lib/automations/queries";
import { RUN_FILTERS, RUN_PAGE } from "@/lib/automations/run-filters";
import { catchUpMeetings, meetingsForCatchUp, postalAddressNeeded, setMode } from "@/lib/automations/engine";
import { definitionProblems } from "@/lib/automations/validate";
import { env } from "@/lib/env";
import { formatPhone } from "@/lib/leads/format";
import { searchDigits } from "@/lib/phone";
import { stageLabel, type Stage } from "@/lib/leads/types";
import { appUrl } from "@/lib/messaging/server";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";

const Input = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), mode: z.enum(["off", "test", "on"]) });

/** Switches the mode; `meetings` = booked meetings it could still start for (the catch-up offer). */
export async function setAutomationMode(input: unknown): Promise<ActionResult<{ canceled: number; meetings: number }>> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "opslabs") return { ok: false, error: "Only Marcel or OpsLabs can switch automations." };
  const p = parse(Input, input);
  if (!p.ok) return p;
  const db = await getDb();
  // On sends real email, and every automated email carries Spiral NY's postal address (US law).
  if (p.data.mode === "on") {
    const problem = await postalAddressNeeded(db, p.data.key);
    if (problem) return { ok: false, error: problem };
  }
  const r = await setMode(db, p.data.key, p.data.mode, user.id);
  refresh();
  if (!r.ok) return r;
  return { ...r, meetings: await meetingsForCatchUp(db, p.data.key) };
}

// ---- The builder (R6): anyone on the team drafts; Marcel and OpsLabs publish and archive. ----

const isManager = (role: string) => role === "owner" || role === "opslabs";
const Key = z.string().regex(/^[a-z][a-z0-9_]{1,59}$/);

export async function createAutomationAction(input: unknown): Promise<ActionResult<{ key: string }>> {
  const user = await requireUser();
  const p = parse(z.object({ name: z.string().max(120), folder: z.string().max(60).nullable(), event: z.string().max(40) }), input);
  if (!p.ok) return p;
  const r = await createAutomation(await getDb(), p.data, user.id);
  if (r.ok) refresh();
  return r;
}

export async function saveDraftAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  const p = parse(z.object({ key: Key, draft: z.unknown() }), input);
  if (!p.ok) return p;
  const r = await saveDraft(await getDb(), p.data.key, p.data.draft, user.id);
  if (r.ok) refresh();
  return r;
}

export async function discardDraftAction(input: unknown): Promise<ActionResult> {
  await requireUser();
  const p = parse(z.object({ key: Key }), input);
  if (!p.ok) return p;
  const r = await discardDraft(await getDb(), p.data.key);
  if (r.ok) refresh();
  return r;
}

export async function publishAction(input: unknown): Promise<ActionResult<{ version: number }>> {
  const user = await requireUser();
  if (!isManager(user.role)) return { ok: false, error: "Only Marcel or OpsLabs can publish automations." };
  const p = parse(z.object({ key: Key }), input);
  if (!p.ok) return p;
  const r = await publishDraft(await getDb(), p.data.key, user.id);
  if (r.ok) refresh();
  return r;
}

export async function archiveAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (!isManager(user.role)) return { ok: false, error: "Only Marcel or OpsLabs can archive automations." };
  const p = parse(z.object({ key: Key }), input);
  if (!p.ok) return p;
  const r = await archiveAutomation(await getDb(), p.data.key, user.id);
  if (r.ok) refresh();
  return r;
}

/** Leads to try an automation on: by name, email or phone. */
export async function findLeadsAction(input: unknown): Promise<ActionResult<{ leads: { id: string; name: string; detail: string }[] }>> {
  const user = await requireUser();
  const p = parse(z.object({ q: z.string().trim().max(80) }), input);
  if (!p.ok) return p;
  const q = p.data.q;
  const digits = searchDigits(q);
  type Row = { id: string; full_name: string | null; email: string | null; phone: string | null; stage: string };
  const db = await getDb();
  const esc = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);
  // Nothing typed: the five leads this person worked on last (their own moves, notes, tasks and
  // edits; imports and syncs touch leads too, so "changed lately" isn't "worked on"), to pick in one click.
  const rows =
    q.length < 2
      ? await db.query<Row>(
          `select p.id, p.full_name, p.email, p.phone, p.stage
             from (select person_id, max(at) as at from spiral.lead_events where actor_id = $1 group by person_id order by max(at) desc limit 20) e
             join spiral.people p on p.id = e.person_id
            where p.removed_at is null and p.origin <> 'lead_sheet'
            order by e.at desc limit 5`,
          [user.id],
        )
      : await db.query<Row>(
          `select id, full_name, email, phone, stage from spiral.people
            where removed_at is null and origin <> 'lead_sheet' and (full_name ilike $1 or email ilike $1 or ($2 <> '' and phone like $2))
            order by coalesce(full_name ilike $3, false) desc, coalesce(full_name ilike $4, false) desc, coalesce(email ilike $3, false) desc,
                     (full_name is not null) desc, updated_at desc
            limit 8`,
          [`%${esc(q)}%`, digits ? `%${digits}%` : "", `${esc(q)}%`, `% ${esc(q)}%`],
        );
  return {
    ok: true,
    leads: rows.map((r) => ({
      id: r.id,
      name: r.full_name ?? r.email ?? (r.phone ? formatPhone(r.phone) : "Unnamed lead"),
      detail: [r.full_name ? r.email : null, r.phone ? formatPhone(r.phone) : null, stageLabel(r.stage as Stage)].filter(Boolean).join(", "),
    })),
  };
}

/** What the automation as it's on screen would do for this lead, from now. Sends and changes nothing. */
export async function tryItAction(input: unknown): Promise<ActionResult<{ run: DryRun }>> {
  await requireUser();
  const p = parse(z.object({ key: Key, personId: z.uuid(), definition: z.unknown() }), input);
  if (!p.ok) return p;
  const problems = definitionProblems(p.data.definition);
  if (problems.length) return { ok: false, error: `Fix this first: ${problems[0]}` };
  const db = await getDb();
  const uploaded = new Set((await automationFiles(db, p.data.key)).map((f) => f.key));
  const run = await dryRun(db, DefinitionSchema.parse(p.data.definition), p.data.personId, { now: new Date(), timeZone: env().TIMEZONE, appUrl: appUrl(), uploaded });
  return { ok: true, run };
}

/** "Who's been through it", one group at a time ("Sent the documents back"), RUN_PAGE runs from `offset`. */
export async function automationRunsAction(input: unknown): Promise<ActionResult<{ runs: LabeledRun[] }>> {
  await requireUser();
  const p = parse(z.object({ key: Key, filter: z.enum(RUN_FILTERS), offset: z.number().int().min(0).max(1_000_000) }), input);
  if (!p.ok) return p;
  const runs = await automationRuns(await getDb(), p.data.key, { filter: p.data.filter, offset: p.data.offset, limit: RUN_PAGE });
  return { ok: true, runs: labelRuns(runs, env().TIMEZONE) };
}

/** Going live with a meeting automation: start it for the meetings booked before it went live. */
export async function catchUpMeetingsAction(input: unknown): Promise<ActionResult<{ queued: number }>> {
  const user = await requireUser();
  if (!isManager(user.role)) return { ok: false, error: "Only Marcel or OpsLabs can do this." };
  const p = parse(z.object({ key: Key }), input);
  if (!p.ok) return p;
  const r = await catchUpMeetings(await getDb(), p.data.key);
  if (r.ok) refresh();
  return r;
}
