"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Download, Tag, Trash2, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { bulkAssignLeads, bulkMoveStage, bulkRemoveLeads, bulkRestoreLeads, bulkTagLeads, bulkUntagLeads, matchingLeadsAction } from "@/app/(os)/leads/actions";
import { tagChoicesAction } from "@/app/(os)/leads/message-actions";
import type { TagChoice } from "@/lib/leads/types";
import { quoted, startsLive, TagPicker } from "./tag-picker";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatFull } from "@/lib/format";
import { STAGES, type ListSort, type Person, type Stage } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { STAGE_MARKS } from "./stage-series";
import { useLeadAction } from "./use-lead-action";

/** What the bar needs to know about each row shown: to move it from its stage, and to undo. */
export type Row = { id: string; name: string; stage: Stage; assignedId: string | null };

type Ctx = { chosen: Set<string>; toggle: (id: string, on: boolean) => void; setAll: (on: boolean) => void; rows: Row[] };
const Selection = createContext<Ctx | null>(null);

/**
 * Choosing leads in the list (a box on each row, one in the header for the page), and the bar that
 * then acts on all of them: move, assign, tag, export, remove. Rows on screen are chosen one by one
 * or all at once; with every row on screen chosen, "Choose all N that match" takes in every lead
 * the filters match (`query`: the list's own address), up to MATCHING_CAP.
 */
export function SelectionProvider({
  rows,
  total,
  query,
  team,
  sort,
  children,
}: {
  rows: Row[];
  total: number;
  query: string;
  team: Person[];
  sort: ListSort;
  children: React.ReactNode;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Every lead that matches, for the list as it was when they were chosen (a new filter forgets it).
  const [everyone, setEveryone] = useState<{ query: string; rows: Row[]; capped: boolean } | null>(null);
  const all = everyone?.query === query ? everyone : null;
  const visible = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);
  const chosen = useMemo(() => new Set([...picked].filter((id) => visible.has(id))), [picked, visible]);
  const ctx: Ctx = {
    chosen,
    rows,
    toggle: (id, on) => {
      setEveryone(null);
      setPicked((s) => (on ? new Set(s).add(id) : new Set([...s].filter((x) => x !== id))));
    },
    setAll: (on) => {
      setEveryone(null);
      setPicked(on ? new Set(rows.map((r) => r.id)) : new Set());
    },
  };
  const pageAll = rows.length > 0 && chosen.size === rows.length;
  const done = () => {
    setEveryone(null);
    setPicked(new Set());
  };
  // Escape lets go of the choice (as in Gmail or Linear), unless a menu, a dialog or the bar's own
  // question has it.
  const some = chosen.size > 0;
  useEffect(() => {
    if (!some) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('[data-bulk-bar], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      setEveryone(null);
      setPicked(new Set());
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [some]);
  return (
    <Selection.Provider value={ctx}>
      {children}
      {chosen.size > 0 && (
        <BulkBar
          key={all ? "all" : "page"}
          rows={all ? all.rows : rows.filter((r) => chosen.has(r.id))}
          everyone={all ? { capped: all.capped, total } : null}
          offerAll={pageAll && !all && total > rows.length ? { total, choose: (r, capped) => setEveryone({ query, rows: r, capped }) } : null}
          query={query}
          team={team}
          sort={sort}
          onDone={done}
        />
      )}
    </Selection.Provider>
  );
}

type Failed = { ok: false; error: string; code?: string; starts?: string[] };
type Part = { ok: true; done: number; skipped: number; changed: string[] } | Failed;
type Parts = { ok: true; done: number; skipped: number; changed: string[]; stopped: string | null } | Failed;

/**
 * Bulk changes go to the server 500 leads at a time; the counts add up. A part that fails stops the
 * rest, but what the earlier parts changed is still reported (`stopped` says why the rest weren't),
 * so the message is honest and its Undo still puts those back.
 */
async function inParts<T>(items: T[], call: (part: T[]) => Promise<Part>): Promise<Parts> {
  let done = 0;
  let skipped = 0;
  const changed: string[] = [];
  for (let i = 0; i < items.length; i += 500) {
    let r: Part;
    try {
      r = await call(items.slice(i, i + 500));
    } catch (error) {
      if (!i) throw error;
      r = { ok: false, error: "The connection dropped." };
    }
    if (!r) return r; // a redirect (signed out): the router is on its way
    if (!r.ok) return i ? { ok: true, done, skipped, changed, stopped: `${r.error} The other ${formatFull(items.length - i)} weren't changed.` } : r;
    done += r.done;
    skipped += r.skipped;
    changed.push(...r.changed);
  }
  return { ok: true, done, skipped, changed, stopped: null };
}

/** Above this many leads, a change asks first (Undo still works after). */
const ASK_ABOVE = 100;

const useSelection = () => useContext(Selection)!;

const box = "size-4 cursor-pointer rounded accent-[var(--primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * A row's box (above the row's link, so ticking it never opens the lead). The whole 24px square around
 * it is the target: a label, so a tap beside the 16px box ticks it too (the name stays the box's own).
 */
export function RowCheck({ id, name, className }: { id: string; name: string; className?: string }) {
  const { chosen, toggle } = useSelection();
  return (
    <label className={cn("relative z-10 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center", className)}>
      <input type="checkbox" checked={chosen.has(id)} onChange={(e) => toggle(id, e.target.checked)} aria-label={`Choose ${name}`} className={box} />
    </label>
  );
}

/** The header's box: all on this page, none, or some (shown half-ticked). */
export function PageCheck({ className }: { className?: string }) {
  const { chosen, rows, setAll } = useSelection();
  const ref = useRef<HTMLInputElement>(null);
  const all = rows.length > 0 && chosen.size === rows.length;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = chosen.size > 0 && !all;
  }, [chosen.size, all]);
  return (
    <label className={cn("inline-flex size-6 cursor-pointer items-center justify-center", className)}>
      <input ref={ref} type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} aria-label={all ? "Choose none" : "Choose all on this page"} className={box} />
    </label>
  );
}

function BulkBar({
  rows,
  everyone,
  offerAll,
  query,
  team,
  sort,
  onDone,
}: {
  rows: Row[];
  everyone: { capped: boolean; total: number } | null;
  offerAll: { total: number; choose: (rows: Row[], capped: boolean) => void } | null;
  query: string;
  team: Person[];
  sort: ListSort;
  onDone: () => void;
}) {
  const { pending, run } = useLeadAction();
  // A change to many leads, waiting for a yes.
  const [big, setBig] = useState<{ words: string; button: string; act: () => void } | null>(null);
  const askIfMany = (words: string, button: string, act: () => void) => (rows.length > ASK_ABOVE ? setBig({ words, button, act }) : act());
  const chooseAll = () =>
    run(() => matchingLeadsAction({ query }), {
      onOk: (r) => offerAll?.choose(r.rows, r.capped),
    });
  const { setAll, chosen, rows: pageRows } = useSelection();
  const [confirming, setConfirming] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagChoices, setTagChoices] = useState<TagChoice[] | null>(null);
  // A tag that starts an automation that's On, waiting for a yes before tagging many at once.
  const [asking, setAsking] = useState<{ name: string; starts: string[] } | null>(null);
  const exportForm = useRef<HTMLFormElement>(null);
  const n = rows.length;
  const leads = (k: number) => (k === 1 ? "1 lead" : `${formatFull(k)} leads`);
  const ids = rows.map((r) => r.id);

  const said = (r: { done: number; skipped: number; stopped: string | null }, words: string, skippedAs = "changed by someone else first, left as they are") =>
    `${words.replace("{n}", leads(r.done))}${r.skipped ? ` (${formatFull(r.skipped)} ${skippedAs})` : ""}${r.stopped ? `. Then it stopped: ${r.stopped}` : ""}`;
  /** A success, or a warning when a part failed after others went through. */
  const tell = (r: { stopped: string | null }, words: string, undo?: () => void) =>
    (r.stopped ? toast.warning : toast.success)(words, { action: undo ? { label: "Undo", onClick: undo } : undefined, duration: r.stopped ? 12_000 : undefined });

  const move = (to: Stage) => {
    const items = rows.map((r) => ({ id: r.id, from: r.stage, to }));
    const label = STAGES.find((s) => s.key === to)!.label;
    askIfMany(`Move ${leads(n)} to ${label}?`, "Move them", () =>
      run(() => inParts(items, (part) => bulkMoveStage({ items: part })), {
        onOk: (r) => {
          setBig(null);
          onDone();
          // Only the ones this moved: one someone else had moved first stays where they put it.
          const moved = new Set(r.changed);
          const back = items.filter((i) => moved.has(i.id)).map((i) => ({ id: i.id, from: i.to, to: i.from }));
          tell(r, said(r, `Moved {n} to ${label}`), back.length ? () => run(() => inParts(back, (part) => bulkMoveStage({ items: part }))) : undefined);
        },
      }),
    );
  };
  const assignTo = (userId: string | null) => {
    const before = rows.map((r) => ({ id: r.id, was: r.assignedId }));
    const who = userId ? (team.find((t) => t.id === userId)?.name ?? "them") : null;
    askIfMany(who ? `Assign ${leads(n)} to ${who}?` : `Take ${leads(n)} off whoever has them?`, who ? "Assign them" : "Do it", () =>
      run(() => inParts(ids, (part) => bulkAssignLeads({ ids: part, userId })), {
        onOk: (r) => {
          setBig(null);
          onDone();
          const changed = new Set(r.changed);
          tell(r, said(r, who ? `Assigned {n} to ${who}` : "{n} not assigned now"), changed.size ? () => {
            // Back to whoever each had: one change per person they had, for the ones this changed.
            const groups = new Map<string | null, string[]>();
            for (const b of before) if (changed.has(b.id)) groups.set(b.was, [...(groups.get(b.was) ?? []), b.id]);
            for (const [was, group] of groups) run(() => inParts(group, (part) => bulkAssignLeads({ ids: part, userId: was })));
          } : undefined);
        },
      }),
    );
  };
  const openTags = (open: boolean) => {
    setTagOpen(open);
    setAsking(null);
    if (open) tagChoicesAction().then(setTagChoices, () => setTagChoices([]));
  };
  const addTag = (name: string, sure = false) =>
    run(() => inParts(ids, (part) => bulkTagLeads({ ids: part, name, sure })), {
      onOk: (r) => {
        setTagOpen(false);
        setAsking(null);
        onDone();
        // Undo takes it off only the ones this tagged: one that already had it keeps it.
        const tagged = r.changed;
        tell(r, said(r, `Tagged {n} ${quoted(name)}`), tagged.length ? () => run(() => inParts(tagged, (part) => bulkUntagLeads({ ids: part, name }))) : undefined);
      },
      // The server asks too (a list that hadn't loaded, a new tag, an automation any tag starts).
      onError: (r) => {
        if (r.code !== "starts" || !r.starts) return void toast.error(r.error);
        setTagOpen(true);
        setAsking({ name, starts: r.starts });
      },
    });
  const pickTag = (name: string, choice: TagChoice | null) => {
    const live = startsLive(choice);
    if (live.length && n > 1) setAsking({ name, starts: live.map((a) => a.name) });
    else if (n > ASK_ABOVE) {
      setTagOpen(false);
      setBig({ words: `Tag ${leads(n)} ${quoted(name)}?`, button: "Tag them", act: () => addTag(name) });
    } else addTag(name);
  };
  const remove = () =>
    run(() => inParts(ids, (part) => bulkRemoveLeads({ ids: part })), {
      onOk: (r) => {
        setConfirming(false);
        onDone();
        // Undo brings back only the ones this removed (the server also checks they were yours).
        const removed = r.changed;
        tell(r, said(r, "Removed {n} from Leads", "already removed by someone else"), removed.length ? () => run(() => inParts(removed, (part) => bulkRestoreLeads({ ids: part }))) : undefined);
      },
    });

  return (
    <div
      role="region"
      aria-label={`${leads(n)} chosen`}
      data-bulk-bar
      className="fixed inset-x-2 bottom-2 z-40 flex flex-wrap items-center gap-1.5 rounded-2xl border bg-popover p-2 text-sm shadow-lg sm:inset-x-auto sm:bottom-5 sm:left-1/2 sm:w-max sm:max-w-[calc(100vw-2rem)] sm:-translate-x-1/2 sm:pl-4 lg:ml-[116px] lg:rail:ml-8"
    >
      {big ? (
        <>
          <span className="px-1 font-semibold">{big.words}</span>
          <span className="text-muted-foreground max-sm:hidden">Undo puts them back.</span>
          <span className="ml-auto flex gap-1.5">
            <Button type="button" size="sm" disabled={pending} onClick={big.act}>
              {big.button}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setBig(null)}>
              Cancel
            </Button>
          </span>
        </>
      ) : confirming ? (
        <>
          <span className="px-1 font-semibold">Remove {leads(n)} from Leads?</span>
          <span className="text-muted-foreground max-sm:hidden">Their history stays; Undo brings them back.</span>
          <span className="ml-auto flex gap-1.5">
            <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={remove}>
              Remove
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </span>
        </>
      ) : (
        <>
          <span className="px-1 font-semibold tabular" aria-live="polite">
            {everyone ? (everyone.capped ? `The first ${formatFull(n)} that match` : `All ${formatFull(n)} that match`) : `${formatFull(n)} chosen`}
          </span>
          {/* Below 1280 the list has no header box: the page (then all that match) is chosen from here. */}
          {!everyone && chosen.size < pageRows.length && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setAll(true)} className="underline underline-offset-4 xl:hidden">
              Choose all {formatFull(pageRows.length)} on this page
            </Button>
          )}
          {offerAll && (
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={chooseAll} className="underline underline-offset-4">
              Choose all {formatFull(offerAll.total)} that match
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" disabled={pending}>
                Move to…
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-56">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Move {leads(n)} to</DropdownMenuLabel>
              {STAGES.map((s) => (
                <DropdownMenuItem key={s.key} onSelect={() => move(s.key)}>
                  <span aria-hidden className="size-2.5 rounded-full" style={STAGE_MARKS[s.key]} />
                  {s.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" disabled={pending}>
                <UserRound aria-hidden />
                Assign…
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-56">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Assign {leads(n)} to</DropdownMenuLabel>
              {team.map((t) => (
                <DropdownMenuItem key={t.id} onSelect={() => assignTo(t.id)}>
                  {t.name}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => assignTo(null)}>Nobody</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Popover open={tagOpen} onOpenChange={openTags}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="ghost" disabled={pending}>
                <Tag aria-hidden />
                Tag…
              </Button>
            </PopoverTrigger>
            <PopoverContent side="top" align="start" className="w-80 p-3">
              {asking ? (
                <div role="group" aria-label="Before tagging" className="flex flex-col gap-3 text-sm">
                  <p>
                    {quoted(asking.name)} starts {asking.starts.map((a) => quoted(a)).join(" and ")} for each of the {leads(n)}.{" "}
                    {asking.starts.length === 1 ? "It's" : "They're"} On, so the messages go out for real.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" disabled={pending} onClick={() => addTag(asking.name, true)}>
                      Tag {leads(n)}
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setAsking(null)}>
                      Back
                    </Button>
                  </div>
                </div>
              ) : (
                <TagPicker id="bulk-tag" label={`Tag ${leads(n)}`} choices={tagChoices} pending={pending} onPick={pickTag} />
              )}
            </PopoverContent>
          </Popover>
          {/* A form post, so the spreadsheet downloads without leaving the page. */}
          <form ref={exportForm} method="post" action="/api/leads/export" className="contents">
            <input type="hidden" name="ids" value={ids.join(",")} />
            <input type="hidden" name="sort" value={sort} />
            <Button type="submit" size="sm" variant="ghost">
              <Download aria-hidden />
              Export
            </Button>
          </form>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden />
            Remove…
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Choose none" className="ml-auto" onClick={() => setAll(false)}>
            <X aria-hidden />
          </Button>
        </>
      )}
    </div>
  );
}
