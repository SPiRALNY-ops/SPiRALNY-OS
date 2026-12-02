"use client";

import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteTag, renameTag } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section } from "./section";

type Tag = { id: string; name: string; people: number };

/** Every tag and how many leads have it; rename one, or delete it from everyone. */
export function TagsSection({ tags, canEdit }: { tags: Tag[]; canEdit: boolean }) {
  return (
    <Section id="tags" title="Tags" intro="Tags are added on a lead's page. Here you can see them all, rename one, or delete it from every lead.">
      {tags.length === 0 ? (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">No tags yet.</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 3xl:grid-cols-4">
          {tags.map((t) => (
            <TagRow key={t.id} tag={t} canEdit={canEdit} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function TagRow({ tag, canEdit }: { tag: Tag; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(tag.name);
  const { pending, run } = useLeadAction();
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-2.5 text-sm">
      {editing ? (
        <form
          className="flex flex-1 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => renameTag({ id: tag.id, name }), { onOk: () => setEditing(false) });
          }}
        >
          <label htmlFor={`tag-name-${tag.id}`} className="sr-only">
            Tag name
          </label>
          <Input id={`tag-name-${tag.id}`} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="h-8 max-w-64" />
          <Button type="submit" size="sm" disabled={pending}>
            Save
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => (setEditing(false), setName(tag.name))}>
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <span className="min-w-0 flex-1 font-semibold break-words">{tag.name}</span>
          <span className="text-[13px] text-muted-foreground tabular">{tag.people === 1 ? "1 lead" : `${tag.people.toLocaleString("en-US")} leads`}</span>
          {canEdit &&
            (confirming ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold">Take it off {tag.people === 1 ? "1 lead" : `all ${tag.people} leads`}?</span>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={pending}
                  onClick={() => run(() => deleteTag({ id: tag.id }), { onOk: () => toast(`Deleted “${tag.name}”`) })}
                >
                  Delete
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                  Keep
                </Button>
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Rename ${tag.name}`} onClick={() => setEditing(true)}>
                  <Pencil aria-hidden />
                </Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete ${tag.name}`} onClick={() => setConfirming(true)}>
                  <Trash2 aria-hidden />
                </Button>
              </span>
            ))}
        </>
      )}
    </li>
  );
}
