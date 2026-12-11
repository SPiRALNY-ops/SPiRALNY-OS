"use client";

import { startTransition, useEffect, useOptimistic, useRef, useState } from "react";
import { CalendarClock, CalendarPlus, MoreHorizontal, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { addTask, completeTask, deleteTask, editTask, moveTask, reopenTask } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { ChoiceSelect, choiceValue } from "@/components/ui/choice-select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Person, TaskItem } from "@/lib/leads/types";
import { todayIn } from "@/lib/analytics/range";
import { dayInWords } from "@/lib/leads/format";
import { addDaysTo } from "@/lib/time";
import { cn } from "@/lib/utils";
import { actionFailed, holdRefresh, useLeadAction } from "../use-lead-action";

const TZ = "America/New_York";

/** Follow-ups for this lead: what to do, by when, and who does it. Tick one off when it's done. */
export function TasksPanel({ id, tasks, team, viewerId }: { id: string; tasks: TaskItem[]; team: Person[]; viewerId: string }) {
  // Ticks show at once; the server's answer replaces them.
  const [shown, toggle] = useOptimistic(tasks, (list, taskId: string) =>
    list.map((t) => (t.id === taskId ? { ...t, done: t.done ? null : { at: "", by: "You", label: "Just now" } } : t)),
  );
  const [showDone, setShowDone] = useState(false);
  const open = shown.filter((t) => !t.done);
  const done = shown.filter((t) => t.done);

  // A task that leaves its list (ticked, reopened, deleted) takes the focus with it: the focus goes to
  // its neighbour (or the reopened task, or "Add a task"), never to the page. Only when it was lost.
  const section = useRef<HTMLElement>(null);
  const focusTo = useRef<string | null>(null);
  const focusNear = (taskId: string) => {
    const list = shown.find((t) => t.id === taskId)?.done ? done : open;
    const i = list.findIndex((t) => t.id === taskId);
    const near = list[i + 1] ?? list[i - 1];
    focusTo.current = near ? `task-${near.id}` : "";
  };
  useEffect(() => {
    const target = focusTo.current;
    if (target === null) return;
    const el = target ? document.getElementById(target) : section.current?.querySelector<HTMLElement>("[data-add-task]");
    const lost = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
    if (el && el !== document.activeElement && lost) el.focus();
    if (el || !target) focusTo.current = null;
  });

  const flip = (t: TaskItem, undo = false) =>
    startTransition(async () => {
      if (t.done) focusTo.current = `task-${t.id}`;
      else focusNear(t.id);
      toggle(t.id);
      try {
        const r = await (t.done ? reopenTask : completeTask)({ taskId: t.id });
        if (r && !r.ok) toast.error(r.error);
        else if (!undo)
          toast(t.done ? `Reopened: ${t.title}` : `Done: ${t.title}`, {
            action: { label: "Undo", onClick: () => flip({ ...t, done: t.done ? null : { at: "", by: "You", label: "" } }, true) },
          });
      } catch (error) {
        actionFailed(error);
      }
    });

  return (
    <section ref={section} aria-labelledby={`tasks-${id}`} className="flex flex-col gap-3">
      <h3 id={`tasks-${id}`} className="sr-only">
        Tasks
      </h3>
      {open.length === 0 && <p className="text-sm text-muted-foreground">No open tasks.</p>}
      <ul className="flex flex-col gap-1 empty:hidden">
        {open.map((t) => (
          <TaskRow key={t.id} task={t} team={team} viewerId={viewerId} onToggle={() => flip(t)} onGone={() => focusNear(t.id)} />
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
                <TaskRow key={t.id} task={t} team={team} viewerId={viewerId} onToggle={() => flip(t)} onGone={() => focusNear(t.id)} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** Quick moves from a task's menu: the day changes, its time of day stays. */
const MOVES = [
  { label: "Move to tomorrow", days: 1 },
  { label: "Move to next week", days: 7 },
] as const;

/**
 * One task: the box ticks it off; the words open it to change (same form as Add); the ⋯ menu moves it
 * to tomorrow or next week, or deletes it after asking.
 */
function TaskRow({ task, team, viewerId, onToggle, onGone }: { task: TaskItem; team: Person[]; viewerId: string; onToggle: () => void; onGone: () => void }) {
  const { pending, run } = useLeadAction();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const late = !task.done && task.due === "overdue";
  const boxId = `task-${task.id}`;
  const menuButton = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  // What the menu opened ("edit" or "delete"): it takes the focus there, not back to ⋯.
  const next = useRef<"edit" | "delete" | null>(null);
  useEffect(() => (editing ? holdRefresh() : undefined), [editing]);
  useEffect(() => {
    if (deleting) keep.current?.focus();
  }, [deleting]);
  const today = todayIn(TZ);
  const backToMenu = () =>
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) menuButton.current?.focus();
    });

  if (editing) {
    return (
      <li>
        <TaskForm
          idBase={`edit-${task.id}`}
          team={team}
          viewerId={viewerId}
          initial={{ title: task.title, dueOn: task.dueOn ?? "", dueTime: task.dueTime ?? "", assignedTo: task.assigned?.id ?? "", assignedName: task.assigned?.name }}
          submitLabel="Save"
          pendingLabel="Saving…"
          pending={pending}
          onSubmit={(v) =>
            run(() => editTask({ taskId: task.id, ...v }), {
              onOk: () => {
                setEditing(false);
                backToMenu();
              },
            })
          }
          onCancel={() => {
            setEditing(false);
            backToMenu();
          }}
        />
      </li>
    );
  }

  const words = (
    <>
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
    </>
  );

  return (
    <li className="rounded-lg hover:bg-muted/50">
      <div className="flex items-start gap-3 px-1 py-1.5">
        {/* A 24px tap target around the box. */}
        <span className="flex size-6 shrink-0 items-center justify-center">
          <input
            id={boxId}
            type="checkbox"
            checked={Boolean(task.done)}
            onChange={onToggle}
            aria-label={task.done ? `Done: ${task.title}` : task.title}
            className="size-4 accent-[var(--primary)]"
          />
        </span>
        {task.done ? (
          // Plain words: a click to read or copy them never reopens it (only the box does).
          <div className="flex min-w-0 flex-1 flex-col pt-0.5 text-sm">{words}</div>
        ) : (
          <button
            type="button"
            title="Change this task"
            onClick={() => setEditing(true)}
            className="flex min-w-0 flex-1 flex-col items-start rounded pt-0.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
          >
            {words}
          </button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              ref={menuButton}
              type="button"
              aria-label={`More for the task “${task.title}”`}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-52"
            onCloseAutoFocus={(e) => {
              // The form or the question takes the focus (each focuses itself), not ⋯ again.
              if (next.current) e.preventDefault();
              next.current = null;
            }}
          >
            {!task.done && (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    next.current = "edit";
                    setEditing(true);
                  }}
                >
                  <Pencil aria-hidden />
                  Change
                </DropdownMenuItem>
                {MOVES.map((m) => {
                  const day = addDaysTo(today, m.days);
                  if (task.dueOn === day) return null;
                  return (
                    <DropdownMenuItem
                      key={m.days}
                      onSelect={() => run(() => moveTask({ taskId: task.id, dueOn: day }), { onOk: () => toast(`Moved to ${dayInWords(day, today)}`) })}
                    >
                      <CalendarPlus aria-hidden />
                      {m.label}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                next.current = "delete";
                setDeleting(true);
              }}
            >
              <Trash2 aria-hidden />
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {deleting && (
        <div role="group" aria-label="Delete this task" className="flex flex-wrap items-center gap-2 px-1 pb-2 pl-10 text-sm">
          <span>Delete this task?</span>
          <span className="flex shrink-0 gap-2">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => {
                onGone();
                run(() => deleteTask({ taskId: task.id }), { onOk: () => toast("Task deleted") });
              }}
            >
              Delete
            </Button>
            <Button
              ref={keep}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDeleting(false);
                menuButton.current?.focus();
              }}
            >
              Keep it
            </Button>
          </span>
        </div>
      )}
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

type TaskValues = { title: string; dueOn: string; dueTime: string; assignedTo: string; assignedName?: string };

function AddTask({ id, team, viewerId }: { id: string; team: Person[]; viewerId: string }) {
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const release = useRef<(() => void) | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { pending, run } = useLeadAction();
  useEffect(() => () => release.current?.(), []); // closed with the lead mid-way: let the page refresh again
  const close = () => {
    release.current?.();
    release.current = null;
    setOpen(false);
    // The form is gone: focus goes back to "Add a task" (ready for the next one), not to the page.
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) addButton.current?.focus();
    });
  };
  if (!open) {
    return (
      <Button
        ref={addButton}
        data-add-task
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
    <TaskForm
      key={round}
      idBase={`new-${id}`}
      team={team}
      viewerId={viewerId}
      initial={{ title: "", dueOn: "", dueTime: "", assignedTo: team.some((t) => t.id === viewerId) ? viewerId : "" }}
      submitLabel="Add task"
      pendingLabel="Adding…"
      pending={pending}
      onSubmit={(v) =>
        run(() => addTask({ id, ...v }), {
          onOk: () => {
            setRound((n) => n + 1);
            close();
          },
        })
      }
      onCancel={close}
    />
  );
}

/** Adding and changing a task: what, when (quick days, an optional New York time) and who for. */
function TaskForm({
  idBase,
  team,
  viewerId,
  initial,
  submitLabel,
  pendingLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  idBase: string;
  team: Person[];
  viewerId: string;
  initial: TaskValues;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  onSubmit: (v: { title: FormDataEntryValue | null; dueOn: FormDataEntryValue | null; dueTime: string | null; assignedTo: FormDataEntryValue | null }) => void;
  onCancel: () => void;
}) {
  const [due, setDue] = useState(initial.dueOn);
  const [time, setTime] = useState(initial.dueTime);
  const today = todayIn(TZ);
  return (
    <form
      className="@container flex flex-col gap-3 rounded-xl border p-3"
      onKeyDown={(e) => {
        // Not an Escape that closed the "For" menu (drawn elsewhere in the page; it already handled it).
        if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
        e.preventDefault();
        onCancel();
      }}
      // onSubmit, not action: a form action empties the fields even when the save fails.
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        onSubmit({ title: form.get("title"), dueOn: form.get("dueOn"), dueTime: due ? time || null : null, assignedTo: choiceValue(form.get("assignedTo")) });
      }}
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium" htmlFor={`${idBase}-title`}>
        What needs doing
        {/* Grows with a long title so all of it shows; Enter saves (it's one line of words, never a paragraph). */}
        <Textarea
          id={`${idBase}-title`}
          name="title"
          required
          maxLength={200}
          autoFocus
          rows={1}
          defaultValue={initial.title}
          placeholder="Call back about the 90% plan"
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }}
          onChange={(e) => {
            if (e.target.value.includes("\n")) e.target.value = e.target.value.replace(/\s*\n+\s*/g, " ");
          }}
          className="min-h-9 resize-none py-1.5 font-normal field-sizing-content"
        />
      </label>
      <div className="grid gap-3 @[26rem]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${idBase}-due`} className="text-sm font-medium">
            Due
          </label>
          <Input
            id={`${idBase}-due`}
            name="dueOn"
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
            aria-describedby={due ? `${idBase}-due-words` : undefined}
            className="h-9 w-full min-w-0"
          />
          {/* The day in words (the field itself shows the browser's own date order). */}
          {/^\d{4}-\d{2}-\d{2}$/.test(due) && (
            <p id={`${idBase}-due-words`} className="text-xs text-muted-foreground">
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
              <label htmlFor={`${idBase}-time`} className="shrink-0 text-sm text-muted-foreground">
                At
              </label>
              <Input
                id={`${idBase}-time`}
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                aria-describedby={`${idBase}-time-hint`}
                className="h-9 w-36 min-w-0"
              />
              <span id={`${idBase}-time-hint`} className="text-xs text-muted-foreground">
                optional
              </span>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${idBase}-for`} className="text-sm font-medium">
            For
          </label>
          <ChoiceSelect
            id={`${idBase}-for`}
            name="assignedTo"
            defaultValue={initial.assignedTo}
            choices={[
              { value: "", label: "Anyone" },
              ...team.map((t) => ({ value: t.id, label: t.id === viewerId ? `${t.name} (you)` : t.name })),
              // For someone no longer on the team: kept as a choice, so saving other changes doesn't take it off.
              ...(initial.assignedTo && initial.assignedName && !team.some((t) => t.id === initial.assignedTo)
                ? [{ value: initial.assignedTo, label: initial.assignedName }]
                : []),
            ]}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? pendingLabel : submitLabel}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
