"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

export type SegmentedOption<K extends string> = {
  key: K;
  label: React.ReactNode;
  /** Spoken name when the label is only an icon or needs more words. */
  ariaLabel?: string;
  disabled?: boolean;
  /** Why it can't be chosen (shown on hover; also read out). */
  reason?: string;
};

/**
 * One choice out of a few, side by side: Board or List, Text or Email, Off / Test / On. A radio group
 * (arrow keys move between choices), drawn the same everywhere. With `manual`, arrow keys only move the
 * focus and Enter or Space chooses: for choices with consequences (an automation's Off / Test / On).
 */
export function Segmented<K extends string>({
  label,
  options,
  value,
  onChange,
  size = "md",
  disabled = false,
  manual = false,
  className,
}: {
  label: string;
  options: SegmentedOption<K>[];
  value: K;
  onChange: (key: K) => void;
  size?: "sm" | "md";
  /** The whole control (someone who can see but not change it, or while saving). */
  disabled?: boolean;
  /** Arrow keys move the focus only; Enter or Space chooses. */
  manual?: boolean;
  className?: string;
}) {
  const enabled = disabled ? [] : options.filter((o) => !o.disabled);
  const has = (k: K | null | undefined): k is K => k != null && enabled.some((o) => o.key === k);
  // Where Tab lands: the option being moved to, else the chosen one, else (it can't be chosen now) the first that can.
  const [focusKey, setFocusKey] = useState<K | null>(null);
  const tabKey = has(focusKey) ? focusKey : has(value) ? value : enabled[0]?.key;
  const step = (from: K, by: number) => {
    const i = enabled.findIndex((o) => o.key === from);
    return enabled[(i + by + enabled.length) % enabled.length]?.key ?? from;
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn("inline-flex shrink-0 items-center rounded-full bg-muted p-0.5", className)}
      onKeyDown={(e) => {
        if (!enabled.length) return;
        const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        // Step from the option that has the focus (not the saved choice, which may not have changed yet).
        const at = (e.target as HTMLElement).closest("[data-key]")?.getAttribute("data-key") as K | null;
        const next = step(has(at) ? at : (tabKey ?? value), by);
        setFocusKey(next);
        if (!manual && next !== value) onChange(next);
        (e.currentTarget.querySelector(`[data-key="${next}"]`) as HTMLElement | null)?.focus();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusKey(null);
      }}
    >
      {options.map((o) => {
        const selected = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            data-key={o.key}
            aria-checked={selected}
            aria-label={o.ariaLabel}
            title={o.reason}
            disabled={disabled || o.disabled}
            tabIndex={o.key === tabKey ? 0 : -1}
            onFocus={() => setFocusKey(o.key)}
            onClick={() => !selected && onChange(o.key)}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors",
              "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed",
              size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3.5 text-sm",
              selected ? "bg-card font-semibold text-foreground shadow-xs dark:bg-background" : "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground",
            )}
          >
            {o.label}
            {o.reason && <span className="sr-only">, {o.reason}</span>}
          </button>
        );
      })}
    </div>
  );
}
