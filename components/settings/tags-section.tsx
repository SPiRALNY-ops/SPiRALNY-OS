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
export type TagItem = { id: string; name: string; people: number; starts: Starts[]; ends: Starts[] };

const MODE: Record<Starts["mode"], string> = { off: "Off", test: "Test", on: "On" };
const leads = (n: number) => (n === 1 ? "1 lead" : `${n.toLocaleString("en-US")} leads`);

/**
 * Every tag as one row: its name, the leads that have it (opens Leads filtered to them), and the
 * automations it starts or ends (their goal). Rename or delete it (Marcel or OpsLabs); both say first
 * what those automations will do.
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
  const [name, setName] = useState(tag.name);
  // Closing a rename or a delete (Cancel, Keep, Escape) puts the focus back on the button that opened it.
  const renameButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const setEditing = (on: boolean) => {
    setOpen(on ? "edit" : null);
    if (!on) requestAnimationFrame(() => renameButton.current?.focus());
  };
  const cancelRename = () => {
    setEditing(false);
    setName(tag.name);
  };
  const setConfirming = (on: boolean) => {
    setOpen(on ? "delete" : null);
    if (!on) requestAnimationFrame(() => deleteButton.current?.focus());
  };
  const { pending, run } = useLeadAction();
  const starts = tag.starts.length > 0;
  const startsWords = tag.starts.map((a) => quoted(a.name)).join(", ");
  const ends = tag.ends.length > 0;
  const endsWords = tag.ends.map((a) => quoted(a.name)).join(", ");
  const one = tag.ends.length === 1;
  return (
    <li className="group/row grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-0.5 px-5 py-2 text-sm md:grid-cols-[minmax(0,1.2fr)_7rem_minmax(0,1.5fr)_auto]">
      {editing ? (
        <form
          className="col-span-2 flex flex-col gap-2 md:col-span-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => renameTag({ id: tag.id, name }), { onOk: () => setEditing(false) });
          }}
          onKeyDown={(e) => {
            // Escape keeps the tag as it was.
            if (e.key !== "Escape" || e.defaultPrevented) return;
            e.preventDefault();
            cancelRename();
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
            <Button type="button" size="sm" variant="ghost" onClick={cancelRename}>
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
          {ends && (
            <p role="note" className="flex items-start gap-1.5 text-[13px] font-semibold">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {endsWords} {one ? "ends" : "end"} for someone when they get {quoted(tag.name)}. Renamed, {one ? "it" : "they"} won&apos;t end on it any more
                until {one ? "its goal is" : "their goals are"} changed to the new name.
              </span>
            </p>
          )}
        </form>
      ) : (
        <>
          <span className="min-w-0 font-semibold break-words">{tag.name}</span>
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
          {/* Wraps (a row may be two lines) so every automation's name can be read. */}
          <span className="min-w-0 text-[13px] leading-snug break-words text-muted-foreground max-md:empty:hidden">
            {[...tag.starts.map((a) => ({ ...a, verb: "Starts" })), ...tag.ends.map((a) => ({ ...a, verb: "Ends" }))].map((a, i, all) => (
              <span key={`${a.verb}${a.key}`}>
                {i === 0 ? `${a.verb} ` : a.verb === all[i - 1].verb ? ", " : `; ${a.verb.toLowerCase()} `}
                <Link href={`/settings/automations/${a.key}`} className="underline decoration-foreground/30 underline-offset-4 hover:text-foreground hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring">
                  {a.name}
                </Link>{" "}
                ({MODE[a.mode]})
              </span>
            ))}
          </span>
          {/* The buttons stay while the delete is asked about below, so the row's columns never move. */}
          {canEdit && (
            <span className="flex items-center gap-1 text-muted-foreground max-md:col-start-2 max-md:row-span-3 max-md:row-start-1 md:justify-end">
              <Button ref={renameButton} type="button" size="icon-sm" variant="ghost" aria-label={`Rename ${tag.name}`} onClick={() => setEditing(true)}>
                <Pencil aria-hidden />
              </Button>
              <Button
                ref={deleteButton}
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete ${tag.name}`}
                aria-expanded={confirming}
                onClick={() => setConfirming(!confirming)}
              >
                <Trash2 aria-hidden />
              </Button>
            </span>
          )}
          {canEdit && confirming && (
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
                {ends && (
                  <span className="block font-normal text-muted-foreground">
                    {endsWords} {one ? "stays; it ends" : "stay; they end"} for someone only when they&apos;re given {quoted(tag.name)} again.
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
          )}
        </>
      )}
    </li>
  );
}
