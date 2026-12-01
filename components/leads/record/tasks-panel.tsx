"use client";

import { startTransition, useEffect, useOptimistic, useRef, useState } from "react";
import { CalendarClock, Plus, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { addTask, completeTask, deleteTask, reopenTask } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Person, TaskItem } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { selectClass } from "../add-lead-dialog";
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
      <h3 id={`tasks-${id}`} className="text-base font-bold">
        Tasks
      </h3>
      {open.length === 0 && <p className="text-sm text-muted-foreground">Nothing to do yet. Add a follow-up below.</p>}
      <ul className="flex flex-col gap-1">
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

function AddTask({ id, team, viewerId }: { id: string; team: Person[]; viewerId: string }) {
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const release = useRef<(() => void) | null>(null);
  const { pending, run } = useLeadAction();
  useEffect(() => () => release.current?.(), []); // closed with the lead mid-way: let the page refresh again
  const close = () => {
    release.current?.();
    release.current = null;
    setOpen(false);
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
      className="flex flex-col gap-3 rounded-xl border p-3"
      action={(form) =>
        run(() => addTask({ id, title: form.get("title"), dueOn: form.get("dueOn"), assignedTo: form.get("assignedTo") }), {
          onOk: () => {
            setRound((n) => n + 1);
            close();
          },
        })
      }
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium" htmlFor={`new-task-${id}`}>
        What needs doing
        <Input id={`new-task-${id}`} name="title" required maxLength={200} autoFocus placeholder="Call back about the 90% plan" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Due
          <Input name="dueOn" type="date" className="h-9" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          For
          <select name="assignedTo" className={selectClass} defaultValue={team.some((t) => t.id === viewerId) ? viewerId : ""}>
            <option value="">Anyone</option>
            {team.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id === viewerId ? `${t.name} (you)` : t.name}
              </option>
            ))}
          </select>
        </label>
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
