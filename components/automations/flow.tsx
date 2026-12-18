"use client";

import { memo } from "react";
import { CircleAlert, Flag, Plus, Zap } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { describeStep, describeTrigger } from "@/lib/automations/describe";
import { StepWords } from "./step-words";
import type { Definition, Step } from "@/lib/automations/definition";
import type { ListRef } from "@/lib/automations/tree";
import { stepTypeWords } from "@/lib/automations/validate";
import { cn } from "@/lib/utils";
import { isMeetingEvent, STEP_GROUPS, STEP_ICON } from "./config";

export type Selection = "trigger" | string | null;

/**
 * The automation as a flow, top to bottom: what starts it, each step as a card, a "+" between
 * every two (and at the end of each path) to add a step there, and an if/otherwise as two paths
 * side by side. Choosing a card opens it in the panel beside.
 */
export function Flow({
  definition: d,
  selected,
  onSelect,
  onInsert,
  problems,
}: {
  definition: Definition;
  selected: Selection;
  onSelect: (s: Selection) => void;
  onInsert: (at: ListRef, index: number, type: Step["type"]) => void;
  problems: Map<string, string>;
}) {
  // A straight flow reads best as a column of about 44rem (on an ultrawide, cards a screen wide are one
  // long line each); only an if/otherwise, whose two paths sit side by side, takes the wider room.
  const branches = d.steps.some((s) => s.type === "if");
  return (
    // The flow is the container its paths measure: they sit side by side only when each gets room to read.
    <div className={cn("@container/flow mx-auto flex w-full flex-col items-stretch", branches ? "max-w-3xl 2xl:max-w-4xl 3xl:max-w-5xl" : "max-w-[44rem]")}>
      <button
        type="button"
        onClick={() => onSelect("trigger")}
        aria-pressed={selected === "trigger"}
        className={cn(
          // A calm muted card with a hairline (not a charcoal block, which read as a pressed button);
          // orange is only the chosen step's ring.
          "flex items-start gap-3 rounded-2xl border bg-muted p-4 text-left text-foreground transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          selected === "trigger" && "ring-2 ring-brand ring-offset-2 ring-offset-background",
        )}
      >
        <Zap aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block text-xs font-semibold tracking-wide text-muted-foreground">Starts</span>
          <span className="block font-semibold break-words">{describeTrigger(d)}</span>
        </span>
      </button>
      <List steps={d.steps} at={{ parent: null }} depth={0} meeting={isMeetingEvent(d.trigger.event)} selected={selected} onSelect={onSelect} onInsert={onInsert} problems={problems} />
      <div className="flex items-center justify-center gap-2 rounded-full border border-dashed px-4 py-2 text-sm text-muted-foreground">
        <Flag aria-hidden className="size-4" />
        Finished
      </div>
    </div>
  );
}

function List({
  steps,
  at,
  depth,
  meeting,
  selected,
  onSelect,
  onInsert,
  problems,
}: {
  steps: Step[];
  at: ListRef;
  depth: number;
  meeting: boolean;
  selected: Selection;
  onSelect: (s: Selection) => void;
  onInsert: (at: ListRef, index: number, type: Step["type"]) => void;
  problems: Map<string, string>;
}) {
  const plus = (index: number, last: boolean) => <AddStep key={`plus-${index}`} label={last ? "Add a step at the end of this path" : `Add a step here (before step ${index + 1} of this path)`} meeting={meeting} onPick={(t) => onInsert(at, index, t)} />;
  return (
    <div className="flex flex-col items-stretch">
      {plus(0, steps.length === 0)}
      {steps.length > 0 && (
      <ol className="flex flex-col items-stretch">
      {steps.map((s, i) => (
        <li key={s.id} className="flex flex-col items-stretch">
          {s.type === "if" && chainOf(s).length > 1 ? (
            <Branches chain={chainOf(s)} depth={depth} meeting={meeting} selected={selected} onSelect={onSelect} onInsert={onInsert} problems={problems} />
          ) : (
            <StepCard step={s} selected={selected === s.id} problem={problems.get(s.id)} onSelect={onSelect} />
          )}
          {s.type === "if" && chainOf(s).length === 1 && (
            // Yes and Otherwise side by side once each can be about 17rem wide; under that, one above the other.
            <div className={cn("mt-2 grid items-start gap-3", depth < 1 && "@xl/flow:grid-cols-2")}>
              {(["then", "else"] as const).map((side) => (
                <section key={side} aria-label={side === "then" ? "When yes" : "Otherwise"} className="rounded-2xl border border-dashed p-2.5">
                  <p className="px-1 text-xs font-semibold text-muted-foreground">{side === "then" ? "Yes" : "Otherwise"}</p>
                  <List
                    steps={(side === "then" ? s.then : s.else) ?? []}
                    at={{ parent: s.id, side }}
                    depth={depth + 1}
                    meeting={meeting}
                    selected={selected}
                    onSelect={onSelect}
                    onInsert={onInsert}
                    problems={problems}
                  />
                </section>
              ))}
            </div>
          )}
          {plus(i + 1, i === steps.length - 1)}
        </li>
      ))}
      </ol>
      )}
    </div>
  );
}

type IfStep = Extract<Step, { type: "if" }>;

/** An "if" whose otherwise is only another "if" (and so on): the checks in order, first to last. */
function chainOf(s: IfStep): IfStep[] {
  const out = [s];
  let at = s;
  while (at.else?.length === 1 && at.else[0].type === "if") {
    at = at.else[0] as IfStep;
    out.push(at);
  }
  return out;
}

/**
 * The name a check's card wears in a row of checks ("Check 2"), for the panel to call it the same; null
 * for any other step, and for an if/otherwise on its own (its card says "If / otherwise").
 */
export function checkLabel(steps: Step[], id: string): string | null {
  for (const s of steps) {
    if (s.type !== "if") continue;
    const chain = chainOf(s);
    if (chain.length > 1) {
      const n = chain.findIndex((c) => c.id === id);
      if (n >= 0) return `Check ${n + 1}`;
    }
    for (const c of chain) {
      const found = checkLabel(c.then ?? [], id);
      if (found) return found;
    }
    // A lone if's otherwise, or the last otherwise of a row of checks.
    const found = checkLabel(chain[chain.length - 1].else ?? [], id);
    if (found) return found;
  }
  return null;
}

/**
 * Checks in a row ("if… otherwise if… otherwise"): each check's card above its "yes" path, then the last
 * otherwise. The first check that fits wins, as it reads (left to right, or top to bottom). Side by side
 * only where each path gets about 18rem (two checks and an otherwise, in a flow of 56rem: an ultrawide's;
 * more checks always stack); narrower, a check's words would break letter by letter, so the checks stack,
 * first to last. The steps are the same nested if/otherwise underneath; only the drawing is flatter.
 */
function Branches({
  chain,
  depth,
  meeting,
  selected,
  onSelect,
  onInsert,
  problems,
}: {
  chain: IfStep[];
  depth: number;
  meeting: boolean;
  selected: Selection;
  onSelect: (s: Selection) => void;
  onInsert: (at: ListRef, index: number, type: Step["type"]) => void;
  problems: Map<string, string>;
}) {
  const last = chain[chain.length - 1];
  const columns = chain.length + 1;
  return (
    <section aria-label={`${chain.length} checks, the first that fits`} className="flex flex-col gap-2">
      <p className="text-xs font-semibold text-muted-foreground">Checks in order: the first that fits takes its path</p>
      <div className={cn("grid items-start gap-3", depth < 1 && columns === 3 && "@4xl/flow:grid-cols-3")}>
        {chain.map((c, n) => (
          <section key={c.id} aria-label={`Check ${n + 1}`} className="flex flex-col gap-2 rounded-2xl border border-dashed p-2.5">
            <StepCard step={c} label={`Check ${n + 1}`} selected={selected === c.id} problem={problems.get(c.id)} onSelect={onSelect} />
            <p className="px-1 text-xs font-semibold text-muted-foreground">If it fits</p>
            <List steps={c.then ?? []} at={{ parent: c.id, side: "then" }} depth={depth + 1} meeting={meeting} selected={selected} onSelect={onSelect} onInsert={onInsert} problems={problems} />
          </section>
        ))}
        <section aria-label="Otherwise" className="flex flex-col gap-2 rounded-2xl border border-dashed p-2.5">
          <p className="px-1 pt-1 text-xs font-semibold text-muted-foreground">Otherwise (none fit)</p>
          <List steps={last.else ?? []} at={{ parent: last.id, side: "else" }} depth={depth + 1} meeting={meeting} selected={selected} onSelect={onSelect} onInsert={onInsert} problems={problems} />
        </section>
      </div>
    </section>
  );
}

// Memoized: typing in the panel changes one step, so only that card draws again.
const StepCard = memo(function StepCard({ step: s, label, selected, problem, onSelect }: { step: Step; label?: string; selected: boolean; problem?: string; onSelect: (id: string) => void }) {
  const Icon = STEP_ICON[s.type];
  // The card's label already says "Email" or "Text": the line under it is what this one says.
  const words = describeStep(s).text.replace(/^(Email \(with unsubscribe\)|Email|Text) (?=“)/, "");
  return (
    <button
      type="button"
      onClick={() => onSelect(s.id)}
      aria-pressed={selected}
      aria-describedby={problem ? `problem-${s.id}` : undefined}
      className={cn(
        "flex w-full items-start gap-3 rounded-2xl border bg-card p-3.5 text-left transition-shadow hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        // One selection style for the start and every step.
        selected && "ring-2 ring-brand ring-offset-2 ring-offset-background",
        problem && "border-bad",
        s.type === "end" && "bg-muted",
      )}
    >
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", s.type === "email" || s.type === "text" || s.type === "alert" ? "bg-foreground text-background" : "bg-muted text-foreground")}>
        <Icon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-muted-foreground">{label ?? stepTypeWords(s.type)}</span>
        <span className="block text-sm font-semibold break-words">
          <StepWords text={words} />
        </span>
        {problem && (
          <span id={`problem-${s.id}`} className="mt-1 flex items-start gap-1 text-xs font-semibold text-bad">
            <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {problem}
          </span>
        )}
      </span>
    </button>
  );
});

function AddStep({ label, meeting, onPick }: { label: string; meeting: boolean; onPick: (t: Step["type"]) => void }) {
  return (
    // The "+" is quiet (a hairline ring, the muted ink: 5.7:1, never faded with opacity) and turns to ink
    // when the pointer is over it, it has focus or its menu is open.
    <div className="relative flex flex-col items-center py-1 before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-border before:content-['']">
      <span aria-hidden className="h-3" />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="relative inline-flex size-7 items-center justify-center rounded-full border bg-card text-muted-foreground transition-colors hover:border-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:border-foreground data-[state=open]:text-foreground"
          >
            <Plus aria-hidden className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        {/* Two columns (Send and Wait; Decide and Change), so all ten fit above a laptop's fold. */}
        <DropdownMenuContent align="center" collisionPadding={12} className="grid w-[min(36rem,calc(100vw-2rem))] grid-cols-2 gap-x-1">
          {[STEP_GROUPS.slice(0, 2), STEP_GROUPS.slice(2)].map((column, ci) => (
            <div key={ci} className="flex min-w-0 flex-col">
              {column.map((g, gi) => (
                <DropdownMenuGroup key={g.label}>
                  {gi > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="text-xs text-muted-foreground">{g.label}</DropdownMenuLabel>
                  {g.steps
                    .filter((s) => s.type !== "before_appointment" || meeting)
                    .map((s) => (
                      <DropdownMenuItem key={s.type} onSelect={() => onPick(s.type)} className="items-start gap-2.5">
                        <s.Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                        <span className="flex min-w-0 flex-col">
                          <span className="font-semibold">{s.label}</span>
                          {s.hint && <span className="text-xs text-muted-foreground">{s.hint}</span>}
                        </span>
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuGroup>
              ))}
            </div>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-hidden className="h-3" />
    </div>
  );
}
