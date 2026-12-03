"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { addLeadTag, removeLeadTag } from "@/app/(os)/leads/message-actions";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useLeadAction } from "../use-lead-action";

type Tag = { id: string; name: string };

/** The lead's tags (as in HighLevel: "100% benefits", "referral agent"), added and removed in place. */
export function TagsRow({ personId, tags, choices }: { personId: string; tags: Tag[]; choices: (Tag & { people: number })[] }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const { pending, run } = useLeadAction();
  const have = new Set(tags.map((t) => t.id));
  const q = text.trim().toLowerCase();
  const suggestions = choices.filter((c) => !have.has(c.id) && (!q || c.name.toLowerCase().includes(q))).slice(0, 8);
  const exact = choices.some((c) => c.name.toLowerCase() === q);

  const add = (name: string) =>
    run(() => addLeadTag({ id: personId, name }), {
      onOk: () => {
        setText("");
        setOpen(false);
      },
    });

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Tags" role="group">
      {tags.map((t) => (
        <span key={t.id} className="group/tag inline-flex h-6 max-w-56 items-center rounded-full border bg-card pl-2.5 text-xs font-semibold">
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
        <PopoverContent align="start" className="w-64">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (q) add(text);
            }}
            className="flex flex-col gap-2"
          >
            <label htmlFor={`tag-${personId}`} className="text-xs font-semibold">
              Tag
            </label>
            <Input id={`tag-${personId}`} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Type to find or make one" maxLength={60} className="h-9" />
            <ul className="flex max-h-52 flex-col overflow-y-auto">
              {suggestions.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => add(s.name)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {s.name}
                    <span className="text-xs text-muted-foreground tabular">{s.people}</span>
                  </button>
                </li>
              ))}
              {q && !exact && (
                <li>
                  <button
                    type="submit"
                    disabled={pending}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <Plus aria-hidden className="size-3.5" />
                    Make “{text.trim()}”
                  </button>
                </li>
              )}
            </ul>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  );
}
