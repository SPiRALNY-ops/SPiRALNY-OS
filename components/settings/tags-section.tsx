"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Pencil, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { deleteTag, renameTag } from "@/app/(os)/settings/actions";
import { quoted } from "@/components/leads/tag-picker";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, Section } from "./section";

type Starts = { key: string; name: string; mode: "off" | "test" | "on" };
export type TagItem = { id: string; name: string; people: number; starts: Starts[] };

const MODE: Record<Starts["mode"], string> = { off: "Off", test: "Test", on: "On" };
const leads = (n: number) => (n === 1 ? "1 lead" : `${n.toLocaleString("en-US")} leads`);

/**
 * Every tag as one row: its name, the leads that have it (opens Leads filtered to them), and the
 * automations it starts. Rename or delete it (Marcel or OpsLabs); both say first what an automation
 * that starts on it will do.
 */
export function TagsSection({ tags, canEdit }: { tags: TagItem[]; canEdit: boolean }) {
  // One rename or delete open at a time: opening another closes the first.
  const [open, setOpen] = useState<{ id: string; kind: "edit" | "delete" } | null>(null);
  return (
    <Section id="tags" title="Tags" intro="Tags are added on a lead's page. Here you can see them all, rename one, or delete it from every lead.">
      {tags.length === 0 ? (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">No tags yet.</p>
      ) : (
        <Panel>
          <ul className="divide-y">
            {tags.map((t) => (
              <TagRow
                key={t.id}
                tag={t}
                canEdit={canEdit}
                open={open?.id === t.id ? open.kind : null}
                setOpen={(kind) => setOpen(kind ? { id: t.id, kind } : null)}
              />
            ))}
          </ul>
        </Panel>
      )}
    </Section>
  );
}

function TagRow({
  tag,
  canEdit,
  open,
  setOpen,
}: {
  tag: TagItem;
  canEdit: boolean;
  open: "edit" | "delete" | null;
  setOpen: (kind: "edit" | "delete" | null) => void;
}) {
  const editing = open === "edit";
  const confirming = open === "delete";
  const setEditing = (on: boolean) => setOpen(on ? "edit" : null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const setConfirming = (on: boolean) => {
    setOpen(on ? "delete" : null);
    if (!on) requestAnimationFrame(() => deleteButton.current?.focus());
  };
  const [name, setName] = useState(tag.name);
  const { pending, run } = useLeadAction();
  const starts = tag.starts.length > 0;
  const startsWords = tag.starts.map((a) => quoted(a.name)).join(", ");
  return (
    <li className="group/row grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-0.5 px-5 py-2 text-sm md:grid-cols-[minmax(0,1.2fr)_7rem_minmax(0,1.5fr)_auto]">
      {editing ? (
        <form
          className="col-span-2 flex flex-col gap-2 md:col-span-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => renameTag({ id: tag.id, name }), { onOk: () => setEditing(false) });
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`tag-name-${tag.id}`} className="sr-only">
              Tag name
            </label>
            <Input id={`tag-name-${tag.id}`} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="h-8 max-w-64" />
            <Button type="submit" size="sm" disabled={pending || !name.trim() || name.trim() === tag.name}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => (setEditing(false), setName(tag.name))}>
              Cancel
            </Button>
          </div>
          {starts && (
            <p role="note" className="flex items-start gap-1.5 text-[13px] font-semibold">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {startsWords} {tag.starts.length === 1 ? "starts" : "start"} when someone gets {quoted(tag.name)}. Renamed, {tag.starts.length === 1 ? "it" : "they"}{" "}
                won&apos;t start any more until {tag.starts.length === 1 ? "its trigger is" : "their triggers are"} changed to the new name.
              </span>
            </p>
          )}
        </form>
      ) : (
        <>
          <span className="min-w-0 truncate font-semibold" title={tag.name}>
            {tag.name}
          </span>
          <span className="text-[13px] tabular">
            {tag.people > 0 ? (
              <Link
                href={`/leads?view=list&tag=${encodeURIComponent(tag.name)}`}
                className="text-muted-foreground underline decoration-foreground/30 underline-offset-4 hover:text-foreground hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {leads(tag.people)}
                <span className="sr-only"> tagged {tag.name}</span>
              </Link>
            ) : (
              <span className="text-muted-foreground">No leads</span>
            )}
          </span>
          <span className="min-w-0 truncate text-[13px] text-muted-foreground max-md:empty:hidden">
            {starts &&
              tag.starts.map((a, i) => (
                <span key={a.key}>
                  {i === 0 ? "Starts " : ", "}
                  <Link href={`/settings/automations/${a.key}`} className="underline decoration-foreground/30 underline-offset-4 hover:text-foreground hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring">
                    {a.name}
                  </Link>{" "}
                  ({MODE[a.mode]})
                </span>
              ))}
          </span>
          {canEdit &&
            (confirming ? (
              <span
                role="group"
                aria-label={`Delete ${tag.name}`}
                className="col-span-2 mt-1.5 mb-1 flex flex-col gap-2 border-t border-dashed pt-2.5 md:col-span-4"
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  setConfirming(false);
                }}
              >
                <span className="text-[13px] font-semibold">
                  Take {quoted(tag.name)} off {tag.people === 1 ? "1 lead" : `all ${tag.people.toLocaleString("en-US")} leads`}?
                  {starts && (
                    <span className="block font-normal text-muted-foreground">
                      {startsWords} {tag.starts.length === 1 ? "stays; it starts" : "stay; they start"} only when someone is given {quoted(tag.name)} again.
                    </span>
                  )}
                </span>
                <span className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={pending}
                    onClick={() => run(() => deleteTag({ id: tag.id }), { onOk: () => toast(`Deleted ${quoted(tag.name)}`) })}
                  >
                    Delete
                  </Button>
                  {/* The safe answer takes the focus, so Escape (or Enter) keeps the tag. */}
                  <Button type="button" size="sm" variant="ghost" autoFocus onClick={() => setConfirming(false)}>
                    Keep
                  </Button>
                </span>
              </span>
            ) : (
              <span className="flex items-center gap-1 text-muted-foreground max-md:col-start-2 max-md:row-span-3 max-md:row-start-1 md:justify-end">
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Rename ${tag.name}`} onClick={() => setEditing(true)}>
                  <Pencil aria-hidden />
                </Button>
                <Button ref={deleteButton} type="button" size="icon-sm" variant="ghost" aria-label={`Delete ${tag.name}`} onClick={() => setConfirming(true)}>
                  <Trash2 aria-hidden />
                </Button>
              </span>
            ))}
        </>
      )}
    </li>
  );
}
