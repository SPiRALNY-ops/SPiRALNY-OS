"use client";

import { startTransition, useEffect, useOptimistic, useRef, useState } from "react";
import { CalendarClock, Plus, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { addTask, completeTask, deleteTask, reopenTask } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { ChoiceSelect, choiceValue } from "@/components/ui/choice-select";
import { Input } from "@/components/ui/input";
import type { Person, TaskItem } from "@/lib/leads/types";
import { todayIn } from "@/lib/analytics/range";
import { dayInWords } from "@/lib/leads/format";
import { addDaysTo } from "@/lib/time";
import { cn } from "@/lib/utils";
import { actionFailed, holdRefresh, useLeadAction } from "../use-lead-action";

/** Follow-ups for this lead: what to do, by when, and who does it. Tick one off when it's done. */
export function TasksPanel({ id, tasks, team, viewerId }: { id: string; tasks: TaskItem[]; team: Person[]; viewerId: string }) {
  // Ticks show at once; the server's answer replaces them.
  const [shown, toggle] = useOptimistic(tasks, (list, taskId: string) =>
    list.map((t) => (t.id === taskId ? { ...t, done: t.done ? null : { at: "", by: "You", label: "Just now" } } : t)),
  );
  const [showDone, setShowDone] = useState(false);
  const open = shown.filter((t) => !t.done);
  const done = shown.filter((t) => t.done);

  const flip = (t: TaskItem) =>
    startTransition(async () => {
      toggle(t.id);
      try {
        const r = await (t.done ? reopenTask : completeTask)({ taskId: t.id });
        if (r && !r.ok) toast.error(r.error);
      } catch (error) {
        actionFailed(error);
      }
    });

  return (
    <section aria-labelledby={`tasks-${id}`} className="flex flex-col gap-3">
      <h3 id={`tasks-${id}`} className="sr-only">
        Tasks
      </h3>
      {open.length === 0 && <p className="text-sm text-muted-foreground">No open tasks.</p>}
      <ul className="flex flex-col gap-1 empty:hidden">
        {open.map((t) => (
          <TaskRow key={t.id} task={t} onToggle={() => flip(t)} />
        ))}
      </ul>
      <AddTask id={id} team={team} viewerId={viewerId} />
      {done.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={showDone}
            onClick={() => setShowDone((v) => !v)}
            className="text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {showDone ? "Hide finished tasks" : `Show ${done.length} finished ${done.length === 1 ? "task" : "tasks"}`}
          </button>
          {showDone && (
            <ul className="mt-2 flex flex-col gap-1">
              {done.map((t) => (
                <TaskRow key={t.id} task={t} onToggle={() => flip(t)} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function TaskRow({ task, onToggle }: { task: TaskItem; onToggle: () => void }) {
  const { run } = useLeadAction();
  const late = !task.done && task.due === "overdue";
  const inputId = `task-${task.id}`;
  return (
    <li className="group flex items-start gap-3 rounded-lg px-1 py-1.5 hover:bg-muted/50">
      {/* A 24px tap target around the box. */}
      <span className="flex size-6 shrink-0 items-center justify-center">
        <input id={inputId} type="checkbox" checked={Boolean(task.done)} onChange={onToggle} className="size-4 accent-[var(--primary)]" />
      </span>
      <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer pt-0.5 text-sm">
        <span className={cn("font-medium break-words", task.done && "text-muted-foreground line-through")}>{task.title}</span>
        <span className={cn("mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs", late ? "text-bad" : "text-muted-foreground")}>
          {task.done ? (
            <span>
              Done by {task.done.by}
              {task.done.label ? `, ${task.done.label}` : ""}
            </span>
          ) : (
            <>
              {late ? <TriangleAlert aria-hidden className="size-3.5" /> : <CalendarClock aria-hidden className="size-3.5" />}
              <span className={late ? "font-semibold" : ""}>{task.dueLabel}</span>
              {task.assigned && <span className="text-muted-foreground">for {task.assigned.name}</span>}
            </>
          )}
        </span>
      </label>
      <button
        type="button"
        aria-label={`Delete the task “${task.title}”`}
        onClick={() => run(() => deleteTask({ taskId: task.id }), { onOk: () => toast("Task deleted") })}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Trash2 aria-hidden className="size-4" />
      </button>
    </li>
  );
}

/** Quick due dates, in New York's days. */
const PRESETS = [
  { label: "Today", days: 0 },
  { label: "Tomorrow", days: 1 },
  { label: "In 3 days", days: 3 },
  { label: "Next week", days: 7 },
] as const;

function AddTask({ id, team, viewerId }: { id: string; team: Person[]; viewerId: string }) {
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const [due, setDue] = useState("");
  const [time, setTime] = useState("");
  const today = todayIn("America/New_York");
  const release = useRef<(() => void) | null>(null);
  const { pending, run } = useLeadAction();
  useEffect(() => () => release.current?.(), []); // closed with the lead mid-way: let the page refresh again
  const close = () => {
    release.current?.();
    release.current = null;
    setOpen(false);
    setDue("");
    setTime("");
  };
  if (!open) {
    return (
      <Button
        variant="outline"
        className="self-start"
        onClick={() => {
          release.current = holdRefresh();
          setOpen(true);
        }}
      >
        <Plus aria-hidden />
        Add a task
      </Button>
    );
  }
  return (
    <form
      key={round}
      className="@container flex flex-col gap-3 rounded-xl border p-3"
      onKeyDown={(e) => {
        // Not an Escape that closed the "For" menu (drawn elsewhere in the page; it already handled it).
        if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
        e.preventDefault();
        close();
      }}
      // onSubmit, not action: a form action empties the fields even when the save fails.
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        run(() => addTask({ id, title: form.get("title"), dueOn: form.get("dueOn"), dueTime: due ? time || null : null, assignedTo: choiceValue(form.get("assignedTo")) }), {
          onOk: () => {
            setRound((n) => n + 1);
            close();
          },
        });
      }}
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium" htmlFor={`new-task-${id}`}>
        What needs doing
        <Input id={`new-task-${id}`} name="title" required maxLength={200} autoFocus placeholder="Call back about the 90% plan" />
      </label>
      <div className="grid gap-3 @[26rem]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`due-${id}`} className="text-sm font-medium">
            Due
          </label>
          <Input
            id={`due-${id}`}
            name="dueOn"
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
            aria-describedby={due ? `due-words-${id}` : undefined}
            className="h-9 w-full min-w-0"
          />
          {/* The day in words (the field itself shows the browser's own date order). */}
          {/^\d{4}-\d{2}-\d{2}$/.test(due) && (
            <p id={`due-words-${id}`} className="text-xs text-muted-foreground">
              {dayInWords(due, today)}
            </p>
          )}
          <div role="group" aria-label="Quick due dates" className="flex flex-wrap gap-1">
            {PRESETS.map((p) => {
              const day = addDaysTo(today, p.days);
              return (
                <button
                  key={p.label}
                  type="button"
                  aria-pressed={due === day}
                  onClick={() => setDue(day)}
                  className={cn(
                    "inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    due === day ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          {/* A time is optional, and only with a day (New York time). */}
          {due && (
            <div className="mt-1 flex items-center gap-2">
              <label htmlFor={`due-time-${id}`} className="shrink-0 text-sm text-muted-foreground">
                At
              </label>
              <Input
                id={`due-time-${id}`}
                type="time"
                step={900}
                value={time}
                onChange={(e) => setTime(e.target.value)}
                aria-describedby={`due-time-hint-${id}`}
                className="h-9 w-36 min-w-0"
              />
              <span id={`due-time-hint-${id}`} className="text-xs text-muted-foreground">
                optional
              </span>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`for-${id}`} className="text-sm font-medium">
            For
          </label>
          <ChoiceSelect
            id={`for-${id}`}
            name="assignedTo"
            defaultValue={team.some((t) => t.id === viewerId) ? viewerId : ""}
            choices={[{ value: "", label: "Anyone" }, ...team.map((t) => ({ value: t.id, label: t.id === viewerId ? `${t.name} (you)` : t.name }))]}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add task"}
        </Button>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
