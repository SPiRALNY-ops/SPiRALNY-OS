"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { Plus, X } from "lucide-react";
import { addLeadTag, removeLeadTag } from "@/app/(os)/leads/message-actions";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { TagChoice } from "@/lib/leads/types";
import { TagPicker } from "../tag-picker";
import { useLeadAction } from "../use-lead-action";

type Tag = { id: string; name: string };

/** How many tags show below 2xl when `collapse` is on (the rest are one click away). */
const SHOWN = 2;

/**
 * The lead's tags (as in HighLevel: "100% benefits", "referral agent"), added and removed in place.
 * `collapse` (the header): below 2xl only the first two show, then "+N" shows the rest.
 */
export function TagsRow({ personId, tags, choices, collapse = false }: { personId: string; tags: Tag[]; choices: TagChoice[]; collapse?: boolean }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const hiding = collapse && !all && tags.length > SHOWN;
  const { pending, run } = useLeadAction();
  const have = new Set(tags.map((t) => t.id));

  const add = (name: string) =>
    run(() => addLeadTag({ id: personId, name }), {
      onOk: () => setOpen(false),
    });

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Tags" role="group">
      {tags.map((t, i) => (
        <span key={t.id} className={cn("group/tag inline-flex h-6 max-w-56 items-center rounded-full border bg-card pl-2.5 text-xs font-semibold", hiding && i >= SHOWN && "max-2xl:hidden")}>
          <span className="truncate" title={t.name}>
            {t.name}
          </span>
          {/* The × shows on hover or focus with a mouse; always on touch screens. */}
          <button
            type="button"
            aria-label={`Remove the tag ${t.name}`}
            disabled={pending}
            onClick={() => run(() => removeLeadTag({ id: personId, tagId: t.id }))}
            className="-my-px inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/tag:opacity-100"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </span>
      ))}
      {hiding && (
        <button
          type="button"
          onClick={() => setAll(true)}
          aria-label={`Show ${tags.length - SHOWN} more ${tags.length - SHOWN === 1 ? "tag" : "tags"}`}
          className="inline-flex h-6 items-center rounded-full border px-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring 2xl:hidden"
        >
          +{tags.length - SHOWN}
        </button>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex h-6 items-center gap-1 rounded-full border border-dashed px-2.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Plus aria-hidden className="size-3.5" />
            {tags.length ? "Tag" : "Add a tag"}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72">
          <TagPicker id={`tag-${personId}`} label="Tag" choices={choices} exclude={have} pending={pending} onPick={(name) => add(name)} />
        </PopoverContent>
      </Popover>
    </div>
  );
}
