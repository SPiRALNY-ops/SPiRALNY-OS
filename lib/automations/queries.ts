/**
 * What the screens show about automations: the list in Settings, one automation's page, and the
 * runs on a lead's record.
 */
import type { Db } from "@/lib/db/types";
import { displayName } from "@/lib/leads/format";
import { tagKey } from "@/lib/tag-key";
import { startsOf, type Definition, type Instruction } from "./definition";
import { describeStep } from "./describe";
import { momentIn } from "@/lib/leads/moment";
import { lastAction, RUN_FILTERS, type RunFilter, type RunTotals } from "./run-filters";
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
  /** Of those finished, the ones that reached the goal ("Sent the documents back"). */
  reached: number;
  stopped: number;
  failed: number;
  lastRunAt: string | null;
  /** library: from the code (until a person publishes a change); custom: made in the builder. */
  source: "library" | "custom";
  folder: string | null;
  /** Unpublished changes, and when they were last saved. */
  draftSavedAt: string | null;
  /** Never published: only a draft so far (it can't run). */
  unpublished: boolean;
  publishedAt: string | null;
  customized: boolean;
};

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

export async function listAutomations(db: Tx, opts: { key?: string } = {}): Promise<AutomationSummary[]> {
  const rows = await db.query<{
    key: string;
    name: string;
    description: string;
    mode: Mode;
    mode_changed_at: Date | string;
    number: number | null;
    definition: Definition | null;
    draft: { definition?: Definition } | null;
    draft_updated_at: Date | string | null;
    published_at: Date | string | null;
    source: "library" | "custom";
    folder: string | null;
    customized_at: Date | string | null;
    active: number;
    finished: number;
    reached: number;
    stopped: number;
    failed: number;
    last_run_at: Date | string | null;
  }>(
    `select a.key, a.name, a.description, a.mode, a.mode_changed_at, v.number, v.definition, v.published_at, a.draft, a.draft_updated_at, a.source, a.folder, a.customized_at,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'active' and r.test = (a.mode = 'test')) as active,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'done' and r.finished_at > now() - interval '30 days') as finished,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'done' and r.exit_reason is not null and r.finished_at > now() - interval '30 days') as reached,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status in ('exited', 'canceled') and r.finished_at > now() - interval '30 days') as stopped,
            (select count(*)::int from spiral.automation_runs r where r.automation_id = a.id and r.status = 'failed' and r.finished_at > now() - interval '30 days') as failed,
            (select max(started_at) from spiral.automation_runs r where r.automation_id = a.id) as last_run_at
       from spiral.automations a
       left join lateral (select number, definition, published_at from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true
      where a.archived_at is null and ($1::text is null or a.key = $1)
      order by case a.mode when 'on' then 0 when 'test' then 1 else 2 end, a.name`,
    [opts.key ?? null],
  );
  return rows
    .filter((r) => r.definition || r.draft?.definition)
    .map((r) => ({
      key: r.key,
      name: r.name,
      description: r.description,
      mode: r.mode,
      modeChangedAt: iso(r.mode_changed_at)!,
      version: r.number ?? 0,
      definition: (r.definition ?? r.draft!.definition)!,
      active: r.active,
      finished: r.finished,
      reached: r.reached,
      stopped: r.stopped,
      failed: r.failed,
      lastRunAt: iso(r.last_run_at),
      source: r.source,
      folder: r.folder,
      draftSavedAt: r.draft ? iso(r.draft_updated_at) : null,
      unpublished: r.number === null,
      publishedAt: iso(r.published_at),
      customized: Boolean(r.customized_at),
    }));
}

/** Everything the builder needs for one automation: what's published, and the draft being edited. */
export async function automationForBuilder(db: Tx, key: string) {
  const [summary] = await listAutomations(db, { key });
  if (!summary) return null;
  const [row] = await db.query<{ draft: { name: string; description: string; folder: string | null; definition: Definition } | null; published: Definition | null }>(
    `select a.draft, (select definition from spiral.automation_versions v where v.automation_id = a.id order by number desc limit 1) as published
       from spiral.automations a where a.key = $1`,
    [key],
  );
  return { summary, draft: row.draft, published: row.published };
}

/** The folders automations are in, for the list and the builder's folder field. */
export async function automationFolders(db: Tx): Promise<string[]> {
  const rows = await db.query<{ folder: string }>("select distinct folder from spiral.automations where folder is not null and archived_at is null order by folder");
  return rows.map((r) => r.folder);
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

/** Each group of "Who's been through it" as SQL over `spiral.automation_runs r` (the rule in run-filters.ts). */
const RUN_FILTER_SQL: Record<RunFilter, string> = {
  all: "true",
  active: "r.status = 'active'",
  reached: "r.status = 'done' and r.exit_reason is not null",
  finished: "r.status = 'done' and r.exit_reason is null",
  stopped: "r.status in ('exited', 'canceled')",
  failed: "r.status = 'failed'",
};

/** How many runs are in each group, over everyone it has ever run for. */
export async function runTotals(db: Tx, key: string): Promise<RunTotals> {
  const [row] = await db.query<RunTotals>(
    `select ${RUN_FILTERS.map((f) => `count(*) filter (where ${RUN_FILTER_SQL[f]})::int as ${f}`).join(", ")}
       from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id where a.key = $1`,
    [key],
  );
  return row;
}

/** Runs, newest first: everyone or one group, `limit` at a time from `offset`. */
export async function automationRuns(db: Tx, key: string, opts: { filter?: RunFilter; limit?: number; offset?: number } = {}): Promise<RunView[]> {
  const { filter = "all", limit = 50, offset = 0 } = opts;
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
      where a.key = $1 and ${RUN_FILTER_SQL[filter]} order by r.started_at desc, r.id limit $2 offset $3`,
    [key, limit, offset],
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

export type LabeledRun = Omit<RunView, "log"> & {
  startedLabel: string;
  finishedLabel: string | null;
  nextLabel: string | null;
  /** What it did last, in words ("Emailed “Reminder: …”"), skipping waits and checks. */
  last: string | null;
  log: (RunView["log"][number] & { label: string })[];
};

/** Runs with their times in words on New York's clock ("Today, 10:00 AM"), as the page shows them. */
export function labelRuns(runs: RunView[], timeZone: string, now = new Date()): LabeledRun[] {
  const label = (iso: string | null) => (iso ? momentIn(new Date(iso), timeZone, now) : null);
  return runs.map((r) => ({
    ...r,
    startedLabel: label(r.startedAt)!,
    finishedLabel: label(r.finishedAt),
    nextLabel: label(r.nextAt),
    last: lastAction(r.log),
    log: r.log.map((l) => ({ ...l, label: label(l.at)! })),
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
  /**
   * The tag that means it has done its job ("Documents received"), if it has one, and whether the
   * lead has it already (any spelling): the run ends on the next tick, and nothing more is sent.
   */
  goal: { tag: string; met: boolean } | null;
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
    goal: string | null;
  }>(
    `select r.id, a.name, a.key, r.test, r.next_run_at, r.pc, v.program, v.definition->'goal'->>'tag' as goal,
            (select detail from spiral.automation_run_log l where l.run_id = r.id order by l.id desc limit 1) as last
       from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id join spiral.automation_versions v on v.id = r.version_id
      where r.person_id = $1 and r.status = 'active' order by r.next_run_at`,
    [personId],
  );
  const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from spiral.automation_runs where person_id = $1 and status <> 'active' and not test", [personId]);
  const has = rows.some((r) => r.goal)
    ? new Set(
        (await db.query<{ name: string }>("select t.name from spiral.person_tags pt join spiral.tags t on t.id = pt.tag_id where pt.person_id = $1", [personId])).map((t) =>
          tagKey(t.name),
        ),
      )
    : new Set<string>();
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
      const goal = r.goal ? { tag: r.goal, met: has.has(tagKey(r.goal)) } : null;
      return { id: r.id, automation: r.name, key: r.key, test: r.test, nextAt: iso(r.next_run_at), next, last: r.last, goal };
    }),
    earlier: n,
  };
}

/**
 * The automations a tag starts (their published version: "tag.added" with that tag), and those it
 * ends (their goal is that tag), matched however the tag is spelled.
 */
export type TagStarts = {
  get: (tag: string) => { key: string; name: string; mode: Mode }[];
  ends: (tag: string) => { key: string; name: string; mode: Mode }[];
};

/**
 * The automations adding a tag starts: those that name it (any case), and those that start on any
 * tag (no tag named), which every tag starts.
 */
export async function automationsByTag(db: Tx): Promise<TagStarts> {
  const rows = await db.query<{ key: string; name: string; mode: Mode; definition: Definition }>(
    `select a.key, a.name, a.mode, v.definition
       from spiral.automations a
       join lateral (select definition from spiral.automation_versions where automation_id = a.id order by number desc limit 1) v on true
      where a.archived_at is null
        and (v.definition->'trigger'->>'event' = 'tag.added'
             or v.definition->'goal'->>'tag' is not null
             or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(v.definition->'also') = 'array' then v.definition->'also' else '[]'::jsonb end) s
                         where s->>'event' = 'tag.added'))
      order by lower(a.name)`,
  );
  const named = new Map<string, { key: string; name: string; mode: Mode }[]>();
  const anyTag: { key: string; name: string; mode: Mode }[] = [];
  const goals = new Map<string, { key: string; name: string; mode: Mode }[]>();
  for (const r of rows) {
    const one = { key: r.key, name: r.name, mode: r.mode };
    if (r.definition.goal?.tag) {
      const k = tagKey(r.definition.goal.tag);
      goals.set(k, [...(goals.get(k) ?? []), one]);
    }
    // Its trigger and its other ways in (the documents start on a sign-up or on any of five tags).
    for (const start of startsOf(r.definition).filter((s) => s.event === "tag.added")) {
      const want = start.match?.tag;
      if (want === undefined || (Array.isArray(want) && !want.length)) {
        if (!anyTag.some((a) => a.key === one.key)) anyTag.push(one);
        continue;
      }
      for (const tag of Array.isArray(want) ? want : [want]) {
        const k = tagKey(tag);
        const has = named.get(k) ?? [];
        if (!has.some((a) => a.key === one.key)) named.set(k, [...has, one]);
      }
    }
  }
  return {
    get: (tag) => {
      const mine = named.get(tagKey(tag)) ?? [];
      return [...mine, ...anyTag.filter((a) => !mine.some((m) => m.key === a.key))].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    },
    ends: (tag) => goals.get(tagKey(tag)) ?? [],
  };
}
