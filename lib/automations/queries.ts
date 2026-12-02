/**
 * What the screens show about automations: the list in Settings, one automation's page, and the
 * runs on a lead's record.
 */
import type { Db } from "@/lib/db/types";
import { displayName } from "@/lib/leads/format";
import type { Definition, Instruction } from "./definition";
import { describeStep } from "./describe";
import type { Mode } from "./engine";

type Tx = Pick<Db, "query">;

export type AutomationSummary = {
  key: string;
  name: string;
  description: string;
  mode: Mode;
  modeChangedAt: string;
  version: number;
  definition: Definition;
  active: number;
  /** Runs that finished, stopped or failed in the last 30 days. */
  finished: number;
  stopped: number;
  failed: number;
  lastRunAt: string | null;
};

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

export async function listAutomations(db: Tx): Promise<AutomationSummary[]> {
  const rows = await db.query<{
    key: string;
    name: string;
    description: string;
    mode: Mode;
    mode_changed_at: Date | string;
    number: number;
    definition: Definition;
    active: number;
    finished: number;
    stopped: number;
    failed: number;
    last_run_at: Date | string | null;
  }>(
    `select a.key, a.name, a.description, a.mode, a.mode_changed_at, v.number, v.definition,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'active' and r.test = (a.mode = 'test')) as active,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'done' and r.finished_at > now() - interval '30 days') as finished,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status in ('exited', 'canceled') and r.finished_at > now() - interval '30 days') as stopped,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'failed' and r.finished_at > now() - interval '30 days') as failed,
            (select max(started_at) from spiral.automation_runs r where r.automation_id = a.id) as last_run_at
       from spiral.automations a
       join lateral (select number, definition from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true
      order by case a.mode when 'on' then 0 when 'test' then 1 else 2 end, a.name`,
  );
  return rows.map((r) => ({
    key: r.key,
    name: r.name,
    description: r.description,
    mode: r.mode,
    modeChangedAt: iso(r.mode_changed_at)!,
    version: r.number,
    definition: r.definition,
    active: r.active,
    finished: r.finished,
    stopped: r.stopped,
    failed: r.failed,
    lastRunAt: iso(r.last_run_at),
  }));
}

export type RunView = {
  id: string;
  personId: string;
  personName: string;
  test: boolean;
  status: "active" | "done" | "exited" | "failed" | "canceled";
  startedAt: string;
  finishedAt: string | null;
  nextAt: string | null;
  reason: string | null;
  log: { at: string; kind: string; detail: string; messageId: string | null }[];
};

export async function automationRuns(db: Tx, key: string, limit = 50): Promise<RunView[]> {
  const rows = await db.query<{
    id: string;
    person_id: string;
    full_name: string | null;
    email: string | null;
    phone: string | null;
    test: boolean;
    status: RunView["status"];
    started_at: Date | string;
    finished_at: Date | string | null;
    next_run_at: Date | string;
    exit_reason: string | null;
  }>(
    `select r.id, r.person_id, p.full_name, p.email, p.phone, r.test, r.status, r.started_at, r.finished_at, r.next_run_at, r.exit_reason
       from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id join spiral.people p on p.id = r.person_id
      where a.key = $1 order by r.started_at desc limit $2`,
    [key, limit],
  );
  const logs = rows.length
    ? await db.query<{ run_id: string; at: Date | string; kind: string; detail: string; message_id: string | null }>(
        "select run_id, at, kind, detail, message_id from spiral.automation_run_log where run_id = any($1::uuid[]) order by id",
        [rows.map((r) => r.id)],
      )
    : [];
  return rows.map((r) => ({
    id: r.id,
    personId: r.person_id,
    personName: displayName(r),
    test: r.test,
    status: r.status,
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
    nextAt: r.status === "active" ? iso(r.next_run_at) : null,
    reason: r.exit_reason,
    log: logs.filter((l) => l.run_id === r.id).map((l) => ({ at: iso(l.at)!, kind: l.kind, detail: l.detail, messageId: l.message_id })),
  }));
}

export type PersonRun = {
  id: string;
  automation: string;
  key: string;
  test: boolean;
  nextAt: string | null;
  /** What it does next, in words ("Email “You're Almost There!”"). */
  next: string | null;
  last: string | null;
};

/** Runs going on for one lead (and how many finished before). */
export async function personRuns(db: Tx, personId: string): Promise<{ active: PersonRun[]; earlier: number }> {
  const rows = await db.query<{
    id: string;
    name: string;
    key: string;
    test: boolean;
    next_run_at: Date | string;
    pc: number;
    program: Instruction[];
    last: string | null;
  }>(
    `select r.id, a.name, a.key, r.test, r.next_run_at, r.pc, v.program,
            (select detail from spiral.automation_run_log l where l.run_id = r.id order by l.id desc limit 1) as last
       from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id join spiral.automation_versions v on v.id = r.version_id
      where r.person_id = $1 and r.status = 'active' order by r.next_run_at`,
    [personId],
  );
  const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from spiral.automation_runs where person_id = $1 and status <> 'active' and not test", [personId]);
  return {
    active: rows.map((r) => {
      // The next thing it will do: skip over waits and checks to the next action.
      let next: string | null = null;
      for (let i = r.pc; i < r.program.length; i++) {
        const ins = r.program[i];
        if (ins.op === "step" && ins.step.type !== "wait" && ins.step.type !== "before_appointment") {
          next = describeStep(ins.step).text;
          break;
        }
      }
      return { id: r.id, automation: r.name, key: r.key, test: r.test, nextAt: iso(r.next_run_at), next, last: r.last };
    }),
    earlier: n,
  };
}
