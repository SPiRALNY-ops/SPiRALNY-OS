"use client";

import { startTransition, useEffect, useOptimistic, useRef, useState } from "react";
import { toast } from "sonner";
import { addNote, deleteNote, editNote } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { NoteItem } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { actionFailed, holdRefresh, useLeadAction } from "../use-lead-action";

/** Holds the page's auto-refresh while there's unsaved text, so a teammate's change never wipes it. */
function useHoldWhile(active: boolean) {
  useEffect(() => (active ? holdRefresh() : undefined), [active]);
}

/** What the team knows about this lead, newest first. Notes can be changed only by whoever wrote them. */
export function NotesPanel({ id, notes }: { id: string; notes: NoteItem[] }) {
  const [text, setText] = useState("");
  const [shown, addPending] = useOptimistic(notes, (list, note: { key: string; body: string }) => [
    { id: note.key, body: note.body, author: "You", mine: true, at: "", when: "Saving…", edited: false },
    ...list,
  ]);
  useHoldWhile(text.trim().length > 0);
  // The words being saved: a second ⌘+Enter (or click) before the box empties never saves them twice.
  const saving = useRef<string | null>(null);
  const count = useRef(0);

  const submit = () => {
    const body = text.trim();
    if (!body || saving.current === body) return;
    saving.current = body;
    setText(""); // at once, outside the transition, so the box is empty before the next key
    const key = `pending-${++count.current}`;
    // If it didn't save, the words come back, with anything typed since after them (never lost).
    const giveBack = () => setText((now) => [body, now.trim()].filter(Boolean).join("\n\n"));
    startTransition(async () => {
      addPending({ key, body });
      try {
        const r = await addNote({ id, body });
        if (r && !r.ok) {
          toast.error(r.error);
          giveBack();
        }
      } catch (error) {
        giveBack();
        actionFailed(error);
      } finally {
        saving.current = null;
      }
    });
  };

  return (
    <section aria-labelledby={`notes-${id}`} className="flex flex-col gap-3">
      <h3 id={`notes-${id}`} className="sr-only">
        Notes
      </h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-2"
      >
        <label htmlFor={`note-${id}`} className="sr-only">
          New note
        </label>
        <Textarea
          id={`note-${id}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Cmd/Ctrl + Enter saves, like most notes apps.
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          maxLength={5000}
          placeholder="Add a note: what they said, what they're waiting for…"
        />
        {text.trim() && (
          <Button type="submit" className="self-start">
            Save note
          </Button>
        )}
      </form>
      {shown.length > 0 && (
        <ul className="-mx-4 flex flex-col divide-y border-t">
          {shown.map((n) => (
            <Note key={n.id} note={n} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** A note longer than this shows its first four lines, then "Show more". */
const LONG = (body: string) => body.length > 280 || body.split("\n").length > 4;

function Note({ note }: { note: NoteItem }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.body);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { pending, run } = useLeadAction();
  useHoldWhile(editing);
  const saving = note.id.startsWith("pending-");
  const long = LONG(note.body);
  const cancel = () => {
    setText(note.body);
    setEditing(false);
  };

  return (
    <li className="px-4 py-3" aria-busy={saving || undefined}>
      {editing ? (
        <form
          className="flex flex-col gap-2"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            run(() => editNote({ noteId: note.id, body: text }), { onOk: () => setEditing(false) });
          }}
        >
          <label htmlFor={`edit-${note.id}`} className="sr-only">
            Edit note
          </label>
          <Textarea id={`edit-${note.id}`} value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={5000} autoFocus />
          <div className="flex gap-2">
            <Button type="submit" disabled={pending || !text.trim()}>
              Save
            </Button>
            <Button type="button" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          {/* The words first; who and when quietly under them. A long note shows four lines. */}
          <p className={cn("text-sm break-words whitespace-pre-wrap", long && !open && "line-clamp-4")}>{note.body}</p>
          {long && (
            <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={cn(linkButton, "-ml-1.5 text-xs text-muted-foreground")}>
              {open ? "Show less" : "Show more"}
            </button>
          )}
        </>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          {note.author}
          {note.from ? ` in ${note.from}` : ""}, {note.when}
          {note.edited ? " (edited)" : ""}
        </span>
        {note.mine && !saving && !editing && !deleting && (
          <span className="ml-auto flex gap-1">
            <button
              type="button"
              onClick={() => {
                setText(note.body); // the note as it is now, not as it was when this row first drew
                setEditing(true);
              }}
              className={linkButton}
            >
              Edit
            </button>
            <button type="button" onClick={() => setDeleting(true)} className={linkButton}>
              Delete
            </button>
          </span>
        )}
      </div>
      {deleting && (
        <div role="group" aria-label="Delete this note" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <span>Delete this note?</span>
          {/* The two answers stay side by side when the question wraps. */}
          <span className="flex shrink-0 gap-2">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => run(() => deleteNote({ noteId: note.id }), { onOk: () => toast("Note deleted") })}
            >
              Delete
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setDeleting(false)}>
              Keep it
            </Button>
          </span>
        </div>
      )}
    </li>
  );
}

const linkButton =
  "rounded px-1.5 py-1 font-semibold underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring";
