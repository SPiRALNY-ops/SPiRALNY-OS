"use client";

import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { describeCondition } from "@/lib/automations/describe";
import { MAX_ALSO, type Condition, type Definition, type EventType, type Start } from "@/lib/automations/definition";
import { PLANS } from "@/lib/plans";
import { STAGES } from "@/lib/leads/types";
import { tagKey } from "@/lib/tag-key";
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
  wordsAbove = false,
}: {
  idBase: string;
  value: Condition | undefined;
  onChange: (c: Condition | undefined) => void;
  tags: string[];
  empty: string;
  /** The check's words are just above already (a check step's title): a check rows can't show doesn't say them twice. */
  wordsAbove?: boolean;
}) {
  const rules = toRules(value);
  if (!rules) return <InWords value={value} onClear={() => onChange(undefined)} empty={empty} wordsAbove={wordsAbove} />;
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
          <li key={i} className="@container flex flex-col gap-2 rounded-xl border bg-card p-2.5">
            {/* "Must not / be a Spiral NY agent / ×" on one line where the longest check fits whole (24rem);
                narrower (a phone, the step panel), the check takes a line of its own under "Must not", so it's
                never cut to "be a S…". */}
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @[24rem]:grid-cols-[auto_minmax(0,1fr)_auto]">
              <select
                aria-label="Must or must not"
                value={r.not ? "not" : "yes"}
                onChange={(e) => setRule(i, { not: e.target.value === "not" })}
                className={cn(select, "col-start-1 row-start-1 justify-self-start")}
              >
                <option value="yes">Must</option>
                <option value="not">Must not</option>
              </select>
              <select
                aria-label="The check"
                value={r.kind}
                onChange={(e) => setRule(i, { kind: e.target.value as Kind, tag: undefined, stages: undefined, plans: undefined })}
                className={cn(select, "col-span-2 col-start-1 row-start-2 w-full min-w-0 @[24rem]:col-span-1 @[24rem]:col-start-2 @[24rem]:row-start-1")}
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
                className="col-start-2 row-start-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring @[24rem]:col-start-3"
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

/**
 * A check shaped in a way the rows can't show (Spiral OS's own, set up in code: "it started with the tag …
 * or their plan is …"): the whole of it in words, and starting it over, which asks first.
 */
function InWords({ value, onClear, empty, wordsAbove }: { value: Condition | undefined; onClear: () => void; empty: string; wordsAbove: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!value) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const words = describeCondition(value);
  return (
    <div className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
      {!wordsAbove && <p className="font-semibold break-words">{`${words.charAt(0).toUpperCase()}${words.slice(1)}.`}</p>}
      <p className={wordsAbove ? undefined : "text-muted-foreground"}>
        This check came with Spiral OS, set up in its code in a way the rows here can&apos;t show{wordsAbove ? " (the words above are all of it)" : ""}, so it
        can&apos;t be changed a piece at a time. To change it, start it over and build it again with “Add a check”.
      </p>
      {asking ? (
        <div role="group" aria-label="Start this check over" className="flex flex-wrap items-center gap-2">
          <span>Clear this check to build it again? Nothing changes for leads until it&apos;s published.</span>
          <span className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                setAsking(false);
                onClear();
              }}
            >
              Clear it
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAsking(false)}>
              Keep it
            </Button>
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAsking(true)}
          className="inline-flex min-h-6 items-center self-start text-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          Start this check over…
        </button>
      )}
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
            className="size-4 shrink-0 accent-[var(--primary)]"
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

// ---- the trigger: what starts it (one way or a few), narrowed, and "only if" ----------------

/** Several tags, any of which counts: chips with a remove each, and a box to add one (Enter, Add, or leaving it). */
export function TagsInput({ id, value, onChange, tags, label }: { id: string; value: string[]; onChange: (v: string[]) => void; tags: string[]; label: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.trim();
    if (!t) return;
    if (!value.some((v) => tagKey(v) === tagKey(t))) onChange([...value, t]);
    setDraft("");
  };
  const left = tags.filter((t) => !value.some((v) => tagKey(v) === tagKey(t)));
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <ul aria-label={label} className="flex flex-wrap gap-1.5">
          {value.map((t) => (
            <li key={t} className="inline-flex min-h-7 max-w-full items-center gap-0.5 rounded-full border bg-muted py-0.5 pr-0.5 pl-3 text-sm">
              <span className="min-w-0 break-words">{t}</span>
              <button
                type="button"
                aria-label={`Remove “${t}”`}
                onClick={() => onChange(value.filter((v) => v !== t))}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <label htmlFor={id} className="sr-only">
          {value.length ? "Add another tag" : label}
        </label>
        <input
          id={id}
          list={`${id}-list`}
          value={draft}
          maxLength={60}
          placeholder={value.length ? "Or another tag" : "Type or choose a tag"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-3 text-sm"
        />
        <button
          type="button"
          onClick={add}
          disabled={!draft.trim()}
          className="inline-flex h-9 shrink-0 items-center rounded-full border px-3 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:text-muted-foreground disabled:hover:bg-transparent"
        >
          Add
        </button>
      </div>
      <datalist id={`${id}-list`}>
        {left.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </div>
  );
}

/** What one way in is narrowed by ("Which form", "The tag"), with nothing chosen meaning any. */
function StartFields({ start, onChange, idBase, tags }: { start: Start; onChange: (match: Start["match"]) => void; idBase: string; tags: string[] }) {
  const fields = MATCH_FIELDS[start.event] ?? [];
  const match = start.match ?? {};
  const setMatch = (key: string, v: string[]) => {
    const next = { ...match };
    if (!v.length) delete next[key];
    else next[key] = v.length === 1 ? v[0] : v;
    onChange(Object.keys(next).length ? next : undefined);
  };
  return fields.map((f) => (
    <div key={f.key} className="flex flex-col gap-1.5">
      <p className="text-sm font-semibold" id={`${idBase}-${f.key}`}>
        {f.label} <span className="font-normal text-muted-foreground">{f.kind === "tag" ? "(none: any tag; several: any of them)" : "(none ticked: any)"}</span>
      </p>
      {f.kind === "tag" ? (
        <TagsInput id={`${idBase}-${f.key}-input`} value={[match[f.key] ?? []].flat()} onChange={(v) => setMatch(f.key, v)} tags={tags} label={f.label} />
      ) : (
        <Checks label={f.label} options={f.choices} value={[match[f.key] ?? []].flat()} onChange={(v) => setMatch(f.key, v)} />
      )}
    </div>
  ));
}

export function TriggerEditor({ definition: d, onChange, tags }: { definition: Definition; onChange: (d: Definition) => void; tags: string[] }) {
  const also = d.also ?? [];
  const setAlso = (next: Start[]) => {
    const { also: _, ...rest } = d;
    void _;
    onChange(next.length ? { ...rest, also: next } : rest);
  };
  const meeting = isMeetingEvent(d.trigger.event);
  // A meeting automation starts only on its meeting (each meeting gets its own run).
  const otherEvents = EVENTS.filter((e) => !isMeetingEvent(e.event));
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
          {(also.length ? otherEvents : EVENTS).map((e) => (
            <option key={e.event} value={e.event}>
              {e.label}
            </option>
          ))}
        </select>
        {meeting && <p className="text-xs text-muted-foreground">Each meeting gets its own run, so “Wait for the meeting” steps can be used.</p>}
      </div>
      <StartFields start={d.trigger} onChange={(match) => onChange({ ...d, trigger: { ...d.trigger, match } })} idBase="match" tags={tags} />
      {also.map((a, i) => (
        <fieldset key={i} className="flex flex-col gap-4 rounded-xl border p-3">
          <legend className="sr-only">Another way it starts</legend>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`also-${i}-event`} className="text-sm font-semibold">
                Or when
              </label>
              <button
                type="button"
                aria-label="Remove this way it starts"
                onClick={() => setAlso(also.filter((_, j) => j !== i))}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
            <select
              id={`also-${i}-event`}
              value={a.event}
              onChange={(e) => setAlso(also.map((x, j) => (j === i ? { event: e.target.value as EventType } : x)))}
              className={cn(select, "w-full")}
            >
              {otherEvents.map((e) => (
                <option key={e.event} value={e.event}>
                  {e.label}
                </option>
              ))}
            </select>
          </div>
          <StartFields
            start={a}
            onChange={(match) => setAlso(also.map((x, j) => (j === i ? { event: x.event, ...(match ? { match } : {}) } : x)))}
            idBase={`also-${i}`}
            tags={tags}
          />
        </fieldset>
      ))}
      {!meeting && also.length < MAX_ALSO && (
        <button
          type="button"
          onClick={() => setAlso([...also, { event: "tag.added" }])}
          className="inline-flex min-h-8 items-center gap-1.5 self-start rounded-full border px-3 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Plus aria-hidden className="size-4" />
          Add another way it starts
        </button>
      )}
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-semibold">{also.length ? "And whichever way it starts, only if the lead…" : "And only if the lead…"}</p>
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
