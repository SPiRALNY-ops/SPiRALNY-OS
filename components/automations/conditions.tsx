"use client";

import { Plus, X } from "lucide-react";
import { describeCondition } from "@/lib/automations/describe";
import type { Condition, Definition, EventType } from "@/lib/automations/definition";
import { PLANS } from "@/lib/plans";
import { STAGES } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { EVENTS, isMeetingEvent, MATCH_FIELDS } from "./config";

// ---- rules: a condition as rows a person can read and change --------------------------------

type Kind = "tag" | "stage" | "plan" | "agent" | "email" | "phone" | "license";
export type Rule = { kind: Kind; not: boolean; tag?: string; stages?: string[]; plans?: string[] };
export type Rules = { join: "all" | "any"; rules: Rule[] };

const KINDS: { kind: Kind; label: string }[] = [
  { kind: "tag", label: "have the tag" },
  { kind: "stage", label: "be in one of these stages" },
  { kind: "plan", label: "have one of these plans" },
  { kind: "agent", label: "be a Spiral NY agent" },
  { kind: "email", label: "have an email address" },
  { kind: "phone", label: "have a mobile number" },
  { kind: "license", label: "have a license number" },
];

function ruleOf(c: Condition): Rule | null {
  if ("not" in c) {
    const r = ruleOf(c.not);
    return r && !r.not ? { ...r, not: true } : null;
  }
  if ("hasTag" in c) return { kind: "tag", not: false, tag: c.hasTag };
  if ("stageIs" in c) return { kind: "stage", not: false, stages: [...c.stageIs] };
  if ("planIs" in c) return { kind: "plan", not: false, plans: [...c.planIs] };
  if ("kindIs" in c) return { kind: "agent", not: c.kindIs === "lead" };
  if ("hasEmail" in c) return { kind: "email", not: false };
  if ("hasPhone" in c) return { kind: "phone", not: false };
  if ("hasLicense" in c) return { kind: "license", not: false };
  return null;
}

/** The condition as rows, or null when it's shaped in a way rows can't show (it's then shown in words). */
export function toRules(c: Condition | undefined): Rules | null {
  if (!c) return { join: "all", rules: [] };
  const list = "all" in c ? { join: "all" as const, items: c.all } : "any" in c ? { join: "any" as const, items: c.any } : { join: "all" as const, items: [c] };
  const rules = list.items.map(ruleOf);
  return rules.every(Boolean) ? { join: list.join, rules: rules as Rule[] } : null;
}

function conditionOf(r: Rule): Condition {
  const base: Condition =
    r.kind === "tag"
      ? { hasTag: r.tag ?? "" }
      : r.kind === "stage"
        ? { stageIs: (r.stages ?? []) as never }
        : r.kind === "plan"
          ? { planIs: (r.plans ?? []) as never }
          : r.kind === "agent"
            ? { kindIs: "agent" }
            : r.kind === "email"
              ? { hasEmail: true }
              : r.kind === "phone"
                ? { hasPhone: true }
                : { hasLicense: true };
  return r.not ? { not: base } : base;
}

export function fromRules(r: Rules): Condition | undefined {
  if (!r.rules.length) return undefined;
  if (r.rules.length === 1) return conditionOf(r.rules[0]);
  return r.join === "all" ? { all: r.rules.map(conditionOf) } : { any: r.rules.map(conditionOf) };
}

/** Problems a person must fix in the rows (an empty tag, no stage chosen). */
export function ruleProblems(r: Rules): string[] {
  return r.rules.flatMap((x) =>
    x.kind === "tag" && !x.tag?.trim()
      ? ["Choose the tag."]
      : x.kind === "stage" && !x.stages?.length
        ? ["Choose at least one stage."]
        : x.kind === "plan" && !x.plans?.length
          ? ["Choose at least one plan."]
          : [],
  );
}

const select = "h-9 rounded-md border border-input bg-card px-2.5 text-sm";

/** Rows of checks: "Must / have the tag / 2025 campaign", joined by all or any. */
export function ConditionEditor({
  idBase,
  value,
  onChange,
  tags,
  empty,
}: {
  idBase: string;
  value: Condition | undefined;
  onChange: (c: Condition | undefined) => void;
  tags: string[];
  empty: string;
}) {
  const rules = toRules(value);
  if (!rules)
    return (
      <div className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
        <p>{value ? `Only if ${describeCondition(value)}.` : empty}</p>
        <button type="button" onClick={() => onChange(undefined)} className="self-start text-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
          Start this check over
        </button>
      </div>
    );
  const set = (next: Rules) => onChange(fromRules(next));
  const setRule = (i: number, patch: Partial<Rule>) => set({ ...rules, rules: rules.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="flex flex-col gap-2">
      {rules.rules.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Match
          <select value={rules.join} onChange={(e) => set({ ...rules, join: e.target.value as "all" | "any" })} className={select}>
            <option value="all">all of these</option>
            <option value="any">any of these</option>
          </select>
        </label>
      )}
      {rules.rules.length === 0 && <p className="text-sm text-muted-foreground">{empty}</p>}
      <ul className="flex flex-col gap-2">
        {rules.rules.map((r, i) => (
          <li key={i} className="flex flex-col gap-2 rounded-xl border bg-card p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Must or must not" value={r.not ? "not" : "yes"} onChange={(e) => setRule(i, { not: e.target.value === "not" })} className={select}>
                <option value="yes">Must</option>
                <option value="not">Must not</option>
              </select>
              <select
                aria-label="The check"
                value={r.kind}
                onChange={(e) => setRule(i, { kind: e.target.value as Kind, tag: undefined, stages: undefined, plans: undefined })}
                className={cn(select, "min-w-0 flex-1")}
              >
                {KINDS.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Remove this check"
                onClick={() => set({ ...rules, rules: rules.rules.filter((_, j) => j !== i) })}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
            {r.kind === "tag" && <TagInput id={`${idBase}-tag-${i}`} value={r.tag ?? ""} onChange={(tag) => setRule(i, { tag })} tags={tags} />}
            {r.kind === "stage" && (
              <Checks label="Stages" options={STAGES.map((s) => ({ value: s.key, label: s.label }))} value={r.stages ?? []} onChange={(stages) => setRule(i, { stages })} />
            )}
            {r.kind === "plan" && <Checks label="Plans" options={PLANS.map((p) => ({ value: p, label: p === "100%" || p === "90%" ? `${p} plan` : p }))} value={r.plans ?? []} onChange={(plans) => setRule(i, { plans })} />}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => set({ ...rules, rules: [...rules.rules, { kind: "tag", not: false, tag: "" }] })}
        className="inline-flex min-h-8 items-center gap-1.5 self-start rounded-full border px-3 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Plus aria-hidden className="size-4" />
        Add a check
      </button>
      {ruleProblems(rules).length > 0 && <p className="text-sm font-semibold text-bad">{ruleProblems(rules)[0]}</p>}
    </div>
  );
}

export function TagInput({ id, value, onChange, tags, label = "Tag" }: { id: string; value: string; onChange: (v: string) => void; tags: string[]; label?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        list={`${id}-list`}
        value={value}
        maxLength={60}
        placeholder="Type or choose a tag"
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
      />
      <datalist id={`${id}-list`}>
        {tags.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </div>
  );
}

export function Checks({ label, options, value, onChange }: { label: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5">
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <label key={o.value} className="inline-flex min-h-6 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.includes(o.value)}
            onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))}
            className="size-4 accent-[var(--primary)]"
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

// ---- the trigger: what starts it, narrowed, and "only if" ------------------------------------

export function TriggerEditor({ definition: d, onChange, tags }: { definition: Definition; onChange: (d: Definition) => void; tags: string[] }) {
  const fields = MATCH_FIELDS[d.trigger.event] ?? [];
  const match = d.trigger.match ?? {};
  const setMatch = (key: string, v: string | string[] | undefined) => {
    const next = { ...match };
    if (v === undefined || (Array.isArray(v) && !v.length) || v === "") delete next[key];
    else next[key] = v;
    onChange({ ...d, trigger: { ...d.trigger, match: Object.keys(next).length ? next : undefined } });
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="trigger-event" className="text-sm font-semibold">
          Starts when
        </label>
        <select
          id="trigger-event"
          value={d.trigger.event}
          onChange={(e) => {
            const event = e.target.value as EventType;
            const { subjectKey: _, ...rest } = d;
            void _;
            onChange({ ...rest, trigger: { event, ...(d.trigger.when ? { when: d.trigger.when } : {}) }, ...(isMeetingEvent(event) ? { subjectKey: "appointmentId" } : {}) });
          }}
          className={cn(select, "w-full")}
        >
          {EVENTS.map((e) => (
            <option key={e.event} value={e.event}>
              {e.label}
            </option>
          ))}
        </select>
        {isMeetingEvent(d.trigger.event) && <p className="text-xs text-muted-foreground">Each meeting gets its own run, so “Wait for the meeting” steps can be used.</p>}
      </div>
      {fields.map((f) => (
        <div key={f.key} className="flex flex-col gap-1.5">
          <p className="text-sm font-semibold" id={`match-${f.key}`}>
            {f.label} <span className="font-normal text-muted-foreground">(none ticked: any)</span>
          </p>
          {f.kind === "tag" ? (
            <TagInput id={`match-${f.key}-input`} value={typeof match[f.key] === "string" ? (match[f.key] as string) : ""} onChange={(v) => setMatch(f.key, v || undefined)} tags={tags} label={f.label} />
          ) : (
            <Checks label={f.label} options={f.choices} value={[match[f.key] ?? []].flat()} onChange={(v) => setMatch(f.key, v.length === 1 ? v[0] : v)} />
          )}
        </div>
      ))}
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-semibold">And only if the lead…</p>
        <ConditionEditor
          idBase="trigger"
          value={d.trigger.when}
          onChange={(when) => onChange({ ...d, trigger: { ...d.trigger, when } })}
          tags={tags}
          empty="Every lead it happens to. Add a check to narrow it."
        />
      </div>
    </div>
  );
}
