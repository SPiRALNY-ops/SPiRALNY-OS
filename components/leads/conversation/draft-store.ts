"use client";

/**
 * Unsent words in the composer, kept on this device per lead and channel, so a refresh, a closed
 * sheet or a switch between Text and Email never loses them. localStorage when the browser allows
 * it, memory when it doesn't (a private window). Read with useSyncExternalStore: the server and the
 * first render see no draft, then the browser's copy, with no hydration mismatch.
 */
export type Draft = { subject: string; body: string };
const EMPTY = "";
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
let useMemory = false;

function storage(): Storage | null {
  if (useMemory || typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    useMemory = true;
    return null;
  }
}

export const draftKey = (personId: string, channel: string) => `spiral:draft:${personId}:${channel}`;

export function readDraftRaw(key: string): string {
  const s = storage();
  if (s) {
    try {
      return s.getItem(key) ?? EMPTY;
    } catch {
      useMemory = true;
    }
  }
  return memory.get(key) ?? EMPTY;
}

export function parseDraft(raw: string): Draft {
  if (!raw) return { subject: "", body: "" };
  try {
    const d = JSON.parse(raw) as Partial<Draft>;
    return { subject: typeof d.subject === "string" ? d.subject : "", body: typeof d.body === "string" ? d.body : "" };
  } catch {
    return { subject: "", body: "" };
  }
}

export function writeDraft(key: string, d: Draft) {
  const raw = d.subject || d.body ? JSON.stringify(d) : EMPTY;
  const s = storage();
  let stored = false;
  if (s) {
    try {
      if (raw) s.setItem(key, raw);
      else s.removeItem(key);
      stored = true;
    } catch {
      // Full or refused: from now on, memory only (and drop the stale stored copy if we can).
      useMemory = true;
      try {
        s.removeItem(key);
      } catch {
        // Nothing more to do.
      }
    }
  }
  if (!stored) {
    if (raw) memory.set(key, raw);
    else memory.delete(key);
  }
  for (const l of listeners) l();
}

export function subscribeDrafts(onChange: () => void): () => void {
  listeners.add(onChange);
  // Another tab saving a draft for the same lead.
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}
