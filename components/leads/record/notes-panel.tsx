"use client";

import { startTransition, useEffect, useOptimistic, useState } from "react";
import { toast } from "sonner";
import { addNote, deleteNote, editNote } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { NoteItem } from "@/lib/leads/types";
import { actionFailed, holdRefresh, useLeadAction } from "../use-lead-action";

/** Holds the page's auto-refresh while there's unsaved text, so a teammate's change never wipes it. */
function useHoldWhile(active: boolean) {
  useEffect(() => (active ? holdRefresh() : undefined), [active]);
}

/** What the team knows about this lead, newest first. Notes can be changed only by whoever wrote them. */
export function NotesPanel({ id, notes }: { id: string; notes: NoteItem[] }) {
  const [text, setText] = useState("");
  const [shown, addPending] = useOptimistic(notes, (list, body: string) => [
    { id: "pending", body, author: "You", mine: true, at: "", when: "Saving…", edited: false },
    ...list,
  ]);
  useHoldWhile(text.trim().length > 0);

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    startTransition(async () => {
      addPending(body);
      setText("");
      try {
        const r = await addNote({ id, body });
        if (r && !r.ok) {
          toast.error(r.error);
          setText(body); // give the words back
        }
      } catch (error) {
        setText(body);
        actionFailed(error);
      }
    });
  };

  return (
    <section aria-labelledby={`notes-${id}`} className="flex flex-col gap-3">
      <h3 id={`notes-${id}`} className="text-base font-bold">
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
        <ul className="flex flex-col gap-2">
          {shown.map((n) => (
            <Note key={n.id} note={n} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Note({ note }: { note: NoteItem }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.body);
  const { pending, run } = useLeadAction();
  useHoldWhile(editing);
  const saving = note.id === "pending";

  return (
    <li className="rounded-xl border bg-card p-3" aria-busy={saving || undefined}>
      {editing ? (
        <form
          className="flex flex-col gap-2"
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
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setText(note.body);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm break-words whitespace-pre-wrap">{note.body}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          <span className="font-semibold text-foreground">{note.author}</span>
          {note.from ? ` in ${note.from}` : ""}, {note.when}
          {note.edited ? " (edited)" : ""}
        </span>
        {note.mine && !saving && !editing && (
          <span className="ml-auto flex gap-1">
            <button type="button" onClick={() => setEditing(true)} className={linkButton}>
              Edit
            </button>
            <button
              type="button"
              onClick={() => run(() => deleteNote({ noteId: note.id }), { onOk: () => toast("Note deleted") })}
              className={linkButton}
            >
              Delete
            </button>
          </span>
        )}
      </div>
    </li>
  );
}

const linkButton =
  "rounded px-1.5 py-1 font-semibold underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring";
