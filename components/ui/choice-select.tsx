"use client";

import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type Choice = { value: string; label: string; /** A colour dot (a stage's mark). */ dot?: string; /** A line above this choice. */ separated?: boolean };

/** Radix won't take "" as a value; "nothing chosen" travels as this and comes back as "". */
const EMPTY = "__none__";

/**
 * One choice from a short list, drawn like the rest of Spiral OS's menus (not the system's own
 * dropdown, which can't show a dot and opens in OS styling in dark mode). With `name` it sends its
 * value in a form, like a <select>; "" (e.g. "Not known yet") is a normal choice.
 */
export function ChoiceSelect({
  id,
  name,
  value,
  onChange,
  choices,
  label,
  className,
  disabled,
  defaultValue,
}: {
  id?: string;
  name?: string;
  value?: string;
  onChange?: (value: string) => void;
  choices: Choice[];
  /** The spoken name when there's no <label htmlFor> for it. */
  label?: string;
  className?: string;
  disabled?: boolean;
  defaultValue?: string;
}) {
  const to = (v: string | undefined) => (v === undefined ? undefined : v === "" ? EMPTY : v);
  return (
    <Select
      name={name}
      value={to(value)}
      defaultValue={to(defaultValue)}
      onValueChange={(v) => onChange?.(v === EMPTY ? "" : v)}
      disabled={disabled}
    >
      <SelectTrigger id={id} aria-label={label} className={cn("h-9 w-full bg-card data-[size=default]:h-9 dark:bg-input/30", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-72">
        {choices.map((c) => (
          <ChoiceItem key={c.value || EMPTY} choice={c} />
        ))}
      </SelectContent>
    </Select>
  );
}

function ChoiceItem({ choice: c }: { choice: Choice }) {
  return (
    <>
      {c.separated && <SelectSeparator />}
      <SelectItem value={c.value === "" ? EMPTY : c.value} className="py-1.5">
        {c.dot && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: c.dot }} />}
        {c.label}
      </SelectItem>
    </>
  );
}

/** A form field's value from ChoiceSelect (FormData carries the internal "nothing chosen" mark). */
export const choiceValue = (v: FormDataEntryValue | null) => (v === EMPTY ? "" : v);
