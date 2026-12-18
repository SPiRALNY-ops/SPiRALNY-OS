"use client";

import { useState } from "react";
import { Plus, Zap } from "lucide-react";
import { Input } from "@/components/ui/input";
import { formatFull } from "@/lib/format";
import type { TagChoice } from "@/lib/leads/types";
import { cn } from "@/lib/utils";

/** “Name”, unless the name already carries its own quotes. */
export const quoted = (name: string) => (/[“”"]/.test(name) ? name : `“${name}”`);

/** What adding this tag starts, in words: an automation that's On sends; Test and Off don't. */
export function startsLine(starts: TagChoice["starts"]): string | null {
  if (!starts.length) return null;
  return starts
    .map((a) => (a.mode === "on" ? `Starts ${quoted(a.name)}` : a.mode === "test" ? `Starts ${quoted(a.name)} in Test (sends nothing)` : `${quoted(a.name)} would start, but it's Off`))
    .join("; ");
}

/** Tags this would start an automation that's On for. */
export const startsLive = (c: TagChoice | null | undefined) => (c?.starts ?? []).filter((a) => a.mode === "on");

/**
 * Find a tag or make one: the lead's tag row and bulk Tag… share it. Each tag says how many leads
 * have it and, under it, any automation it starts, so a tag is never added without knowing.
 */
export function TagPicker({
  id,
  label,
  choices,
  exclude,
  pending,
  onPick,
}: {
  id: string;
  label: string;
  choices: TagChoice[] | null;
  /** Tag ids not to offer (the lead has them). */
  exclude?: Set<string>;
  pending: boolean;
  onPick: (name: string, choice: TagChoice | null) => void;
}) {
  const [text, setText] = useState("");
  const q = text.trim().toLowerCase();
  const list = choices ?? [];
  const suggestions = list.filter((c) => !exclude?.has(c.id) && (!q || c.name.toLowerCase().includes(q))).slice(0, 8);
  const exact = list.find((c) => c.name.toLowerCase() === q) ?? null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (q) onPick(exact?.name ?? text.trim(), exact);
      }}
      className="flex flex-col gap-2"
    >
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <Input id={id} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Type to find or make one" maxLength={60} autoComplete="off" spellCheck={false} className="h-9" />
      <ul className="flex max-h-60 flex-col overflow-y-auto">
        {choices === null && <li className="px-2 py-1.5 text-sm text-muted-foreground">Loading the tags…</li>}
        {suggestions.map((s) => {
          const line = startsLine(s.starts);
          return (
            <li key={s.id}>
              <button
                type="button"
                disabled={pending}
                onClick={() => onPick(s.name, s)}
                className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="min-w-0 break-words">{s.name}</span>
                  <span className="text-xs text-muted-foreground tabular">{formatFull(s.people)}</span>
                </span>
                {line && (
                  <span className={cn("flex items-start gap-1 text-xs", startsLive(s).length ? "font-semibold text-foreground" : "text-muted-foreground")}>
                    <Zap aria-hidden className="mt-px size-3 shrink-0" />
                    {line}
                  </span>
                )}
              </button>
            </li>
          );
        })}
        {q && !exact && (
          <li>
            <button
              type="submit"
              disabled={pending}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Plus aria-hidden className="size-3.5" />
              Make {quoted(text.trim())}
            </button>
          </li>
        )}
      </ul>
    </form>
  );
}
