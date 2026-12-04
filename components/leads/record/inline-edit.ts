"use client";

import { useEffect, useRef, useState } from "react";
import { holdRefresh } from "../use-lead-action";

/**
 * Editing a value in place on a lead's page, the way the team edits all day: Escape cancels (focus
 * goes back to the pencil), and only one editor is open at a time: opening another saves this one
 * if it was changed, else just closes it. While one is open the page doesn't auto-refresh under it.
 * Forms using it submit through onSubmit (never `action`), so a save that fails keeps what was typed.
 */
const listeners = new Set<(key: string) => void>();

export function useInlineEdit(key: string) {
  const [editing, setEditing] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dirty = useRef(false);

  useEffect(() => {
    if (!editing) return;
    for (const l of listeners) l(key);
    const other = (k: string) => {
      if (k === key) return;
      if (dirty.current) formRef.current?.requestSubmit();
      else setEditing(false);
    };
    listeners.add(other);
    const release = holdRefresh();
    return () => {
      listeners.delete(other);
      release();
    };
  }, [editing, key]);

  const open = () => {
    dirty.current = false;
    setEditing(true);
  };
  /**
   * Closes the editor; `refocus` puts focus back on the pencil (after Escape or Cancel). After a save
   * (`refocus` false) it goes back there too when it was lost with the closed form (focus on the
   * page), never when it's already in another editor (opening one is what saved this one).
   */
  const close = (refocus = true) => {
    dirty.current = false;
    setEditing(false);
    requestAnimationFrame(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (refocus || lost) triggerRef.current?.focus();
    });
  };
  /** A choice from a list is saving as it was picked: opening another editor needn't send it again. */
  const saving = () => {
    dirty.current = false;
  };
  const formProps = {
    ref: formRef,
    // The server's check speaks (in the field's own words, under it), never the browser's bubble.
    noValidate: true,
    onKeyDown: (e: React.KeyboardEvent) => {
      // Not an Escape a menu inside already handled (a menu is drawn elsewhere in the page).
      if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    },
    onInput: () => {
      dirty.current = true;
    },
  };
  return { editing, open, close, saving, formProps, triggerRef };
}
