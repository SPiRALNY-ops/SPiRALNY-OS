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
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-stretch 3xl:max-w-4xl">
      <button
        type="button"
        onClick={() => onSelect("trigger")}
        aria-pressed={selected === "trigger"}
        className={cn(
          "flex items-start gap-3 rounded-2xl bg-sidebar p-4 text-left text-sidebar-foreground transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          selected === "trigger" && "ring-2 ring-brand ring-offset-2 ring-offset-background",
        )}
      >
        <Zap aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
        <span className="min-w-0">
          <span className="block text-xs font-semibold tracking-wide text-sidebar-foreground">Starts</span>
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
          <StepCard step={s} selected={selected === s.id} problem={problems.get(s.id)} onSelect={onSelect} />
          {s.type === "if" && (
            <div className={cn("mt-2 grid items-start gap-3", depth < 1 ? "lg:grid-cols-2" : "")}>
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

// Memoized: typing in the panel changes one step, so only that card draws again.
const StepCard = memo(function StepCard({ step: s, selected, problem, onSelect }: { step: Step; selected: boolean; problem?: string; onSelect: (id: string) => void }) {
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
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", s.type === "email" || s.type === "text" || s.type === "alert" ? "bg-sidebar text-brand" : "bg-muted text-foreground")}>
        <Icon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-muted-foreground">{stepTypeWords(s.type)}</span>
        <span className="block text-sm font-semibold break-words">{words}</span>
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
    // The "+" shows when the pointer is over the gap between two steps (or it has focus); always on touch screens.
    <div className="group/add relative flex flex-col items-center py-1 before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-border before:content-['']">
      <span aria-hidden className="h-3" />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="relative inline-flex size-7 items-center justify-center rounded-full border bg-card text-muted-foreground transition-[color,border-color,opacity] hover:border-foreground hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:border-foreground data-[state=open]:text-foreground data-[state=open]:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/add:opacity-100"
          >
            <Plus aria-hidden className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="w-72">
          {STEP_GROUPS.map((g, gi) => (
            <DropdownMenuGroup key={g.label}>
              {gi > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs text-muted-foreground">{g.label}</DropdownMenuLabel>
              {g.steps
                .filter((s) => s.type !== "before_appointment" || meeting)
                .map((s) => (
                  <DropdownMenuItem key={s.type} onSelect={() => onPick(s.type)} className="items-start gap-2.5">
                    <s.Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span className="flex flex-col">
                      <span className="font-semibold">{s.label}</span>
                      {s.hint && <span className="text-xs text-muted-foreground">{s.hint}</span>}
                    </span>
                  </DropdownMenuItem>
                ))}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-hidden className="h-3" />
    </div>
  );
}
