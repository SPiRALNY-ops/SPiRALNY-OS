"use client";

import { startTransition, useOptimistic, useRef, useState } from "react";
import Link from "next/link";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { toast } from "sonner";
import { moveStage } from "@/app/(os)/leads/actions";
import { FilterChips } from "@/components/analytics/table-tools";
import { formatFull } from "@/lib/format";
import { hasFilters, leadsHref, PAGE_SIZE, type LeadsView } from "@/lib/leads/params";
import { OPEN_STAGES, STAGES, stageLabel, type BoardData, type LeadCard, type Stage } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { markOpened } from "./board-memory";
import { Assignee, dragGuard, LeadCardView } from "./lead-card";
import { NoMatches } from "./no-matches";
import { STAGE_MARKS } from "./stage-series";
import { actionFailed, holdRefresh } from "./use-lead-action";

type Move = { id: string; to: Stage };

/** The board with one card moved: out of its stage, onto the top of the new one. */
function applyMove(board: BoardData, { id, to }: Move): BoardData {
  const from = STAGES.find((s) => board.cards[s.key].some((c) => c.id === id))?.key;
  if (!from || from === to) return board;
  const card = board.cards[from].find((c) => c.id === id)!;
  return {
    ...board,
    counts: { ...board.counts, [from]: board.counts[from] - 1, [to]: board.counts[to] + 1 },
    cards: {
      ...board.cards,
      [from]: board.cards[from].filter((c) => c.id !== id),
      [to]: [{ ...card, stage: to, daysInStage: 0, stageChangedLabel: "Today", stageKnown: true }, ...board.cards[to]],
    },
  };
}

const KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];

/**
 * Where an arrow key goes from a card on the wide board: up and down within its column, left and right
 * to the card nearest its height in the next column that has any, Home and End to a column's first
 * and last. Columns are read as they're drawn (Signed and Not interested share one below 1800 wide),
 * and hidden cards are skipped. Null at an edge.
 */
function neighbour(root: HTMLElement, from: HTMLElement, key: string): HTMLElement | null {
  const columns = new Map<number, HTMLElement[]>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-board-item]")) {
    if (!el.getClientRects().length) continue;
    const x = Math.round((el.closest("[data-stage]") ?? el).getBoundingClientRect().left);
    columns.set(x, [...(columns.get(x) ?? []), el]);
  }
  const order = [...columns.keys()].sort((a, b) => a - b).map((x) => columns.get(x)!);
  const c = order.findIndex((col) => col.includes(from));
  if (c < 0) return null;
  const col = order[c];
  const i = col.indexOf(from);
  if (key === "ArrowUp") return col[i - 1] ?? null;
  if (key === "ArrowDown") return col[i + 1] ?? null;
  if (key === "Home") return col[0];
  if (key === "End") return col[col.length - 1];
  const next = order[c + (key === "ArrowRight" ? 1 : -1)];
  if (!next) return null;
  const top = from.getBoundingClientRect().top;
  const gap = (el: HTMLElement) => Math.abs(el.getBoundingClientRect().top - top);
  return next.reduce((best, el) => (gap(el) < gap(best) ? el : best));
}

/** After "Move to…" on the wide board: the card keeps the focus once it's drawn in its new stage. */
function focusWhenMoved(id: string, stage: Stage, frames = 20) {
  const card = [...document.querySelectorAll<HTMLElement>(`[data-board-item="${id}"]`)].find(
    (el) => el.getClientRects().length > 0 && el.closest<HTMLElement>("[data-stage]")?.dataset.stage === stage,
  );
  if (card) card.focus();
  else if (frames > 0) requestAnimationFrame(() => focusWhenMoved(id, stage, frames - 1));
}

// Drop where the pointer is; when it's between columns, the column the card overlaps most.
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

export function Board({ data, view }: { data: BoardData; view: LeadsView }) {
  const [board, addMove] = useOptimistic(data, applyMove);
  const [active, setActive] = useState<LeadCard | null>(null);
  const filtered = hasFilters(view.filters);
  // On a phone, the stage chosen; under a search or a chip that found nobody there, the first stage it
  // found someone in instead (typing a search moves to where the matches are, not an empty New).
  const [picked, setPhoneStage] = useState<Stage>(view.filters.stage ?? "new");
  const phoneStage = filtered && board.counts[picked] === 0 ? (STAGES.find((s) => board.counts[s.key] > 0)?.key ?? picked) : picked;
  const release = useRef<(() => void) | null>(null);
  // The keyboard: one Tab stop per stage (the card last focused there, else its first), arrows between.
  const [stops, setStops] = useState<Partial<Record<Stage, string>>>({});
  const tabStop = (stage: Stage) => {
    const id = stops[stage];
    return id && board.cards[stage].some((c) => c.id === id) ? id : board.cards[stage][0]?.id;
  };
  const sensors = useSensors(
    // A short movement starts a drag; a plain click still opens the lead.
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    // On a touch screen, press and hold, so the page still scrolls under a finger.
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  );

  function move(card: LeadCard, to: Stage, undo = true) {
    const from = card.stage;
    if (from === to) return;
    startTransition(async () => {
      addMove({ id: card.id, to });
      try {
        const result = await moveStage({ id: card.id, from, to });
        if (!result) return;
        if (!result.ok) toast.error(result.error);
        else if (undo)
          toast(`${card.name} moved to ${stageLabel(to)}`, {
            id: `move-${card.id}`,
            action: { label: "Undo", onClick: () => move({ ...card, stage: to }, from, false) },
          });
      } catch (error) {
        actionFailed(error);
      }
    });
  }

  const onDragStart = (e: DragStartEvent) => {
    release.current = holdRefresh();
    setActive((e.active.data.current as { card: LeadCard }).card);
  };
  const onDragEnd = (e: DragEndEvent) => {
    release.current?.();
    setActive(null);
    dragGuard.endedAt = Date.now();
    const card = (e.active.data.current as { card: LeadCard }).card;
    const to = e.over?.id as Stage | undefined;
    if (to && to !== card.stage) move(card, to);
  };

  const more = (stage: Stage) => board.counts[stage] - board.cards[stage].length;

  const onFocus = (e: React.FocusEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    const id = el.dataset.boardItem;
    const stage = el.closest<HTMLElement>("[data-stage]")?.dataset.stage as Stage | undefined;
    if (id && stage && stops[stage] !== id) setStops((s) => ({ ...s, [stage]: id }));
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const from = e.target as HTMLElement;
    if (active || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !KEYS.includes(e.key) || !from.dataset.boardItem) return;
    e.preventDefault();
    neighbour(e.currentTarget, from, e.key)?.focus();
  };

  // A search or filter that found nobody: one plain message, not six empty columns.
  if (filtered && board.total === 0) return <NoMatches view={view} />;

  return (
    <>
      {/* Wide screens: the board, as tall as the window; each column scrolls on its own. */}
      <div role="group" aria-label="Board" aria-describedby="board-keys" onFocus={onFocus} onKeyDown={onKeyDown} className="hidden min-h-0 flex-1 xl:flex xl:flex-col">
        <p id="board-keys" className="sr-only">
          The arrow keys move between leads and stages; Tab goes on to the next stage.
        </p>
        <DndContext
          id="leads-board"
          sensors={sensors}
          collisionDetection={collision}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => {
            release.current?.();
            setActive(null);
            // Escape mid-drag, then let go over the same card: that click mustn't open the lead.
            dragGuard.endedAt = Date.now();
          }}
          accessibility={{
            screenReaderInstructions: { draggable: "Use the Move to menu on each card to change its stage." },
            announcements: {
              onDragStart: () => "Picked up a lead.",
              onDragOver: ({ over }) => (over ? `Over ${stageLabel(over.id as Stage)}.` : "Not over a stage."),
              onDragEnd: ({ over }) => (over ? `Moved to ${stageLabel(over.id as Stage)}.` : "Put back."),
              onDragCancel: () => "Put back.",
            },
          }}
        >
          {/* Six columns from 1800 wide; below, Signed and Not interested share the fifth. A stage with
              nobody in it (or nobody a search or chip found) is a narrow column, so the ones with leads
              get the room. The widths never change while a card is in the air: a column moving under
              the pointer drops cards in the wrong stage. */}
          <div
            className="grid min-h-0 flex-1 grid-cols-[var(--open)_minmax(0,0.85fr)] gap-3 3xl:grid-cols-[var(--open)_minmax(0,1fr)_minmax(0,1fr)]"
            style={{ "--open": OPEN_STAGES.map((s) => (board.counts[s] ? "minmax(0,1fr)" : "10.5rem")).join(" ") } as React.CSSProperties}
          >
            {OPEN_STAGES.map((stage) => (
              <Column key={stage} stage={stage} count={board.counts[stage]} dragging={Boolean(active)} fill>
                {board.cards[stage].map((card) => (
                  <DraggableCard
                    key={card.id}
                    card={card}
                    tabStop={card.id === tabStop(stage)}
                    onMove={(to) => {
                      move(card, to);
                      focusWhenMoved(card.id, to);
                    }}
                  />
                ))}
                {more(stage) > 0 && (
                  <Link href={leadsHref(view, { limit: view.limit + PAGE_SIZE })} scroll={false} className={moreLink}>
                    Show {Math.min(more(stage), PAGE_SIZE)} more
                  </Link>
                )}
              </Column>
            ))}
            <div className="flex min-h-0 flex-col gap-3 overflow-y-auto 3xl:contents">
              {(["signed", "not_interested"] as const).map((stage) => {
                // Under a search, filter or chip the answer shows whole (all loaded, up to 30), and a
                // closed stage it found nobody in steps aside (back while a card is dragged, to drop on).
                const cut = !filtered && board.cards[stage].length > SHARED_COLUMN_ROWS;
                if (filtered && board.counts[stage] === 0 && !active) return null;
                return (
                  <Column key={stage} stage={stage} count={board.counts[stage]} compact>
                    {board.cards[stage].map((card, i) => (
                      <ClosedRow key={card.id} card={card} tabStop={card.id === tabStop(stage)} className={cut && i >= SHARED_COLUMN_ROWS ? "hidden 3xl:flex" : undefined} />
                    ))}
                    {/* Below 1800 only the first rows show, so "Show all" is there whenever any are hidden. */}
                    {(board.counts[stage] > board.cards[stage].length || cut) && (
                      <Link
                        href={leadsHref(view, { view: "list", filters: { stage }, limit: 0 })}
                        className={cn(moreLink, board.counts[stage] <= board.cards[stage].length && "3xl:hidden")}
                      >
                        Show all {formatFull(board.counts[stage])}
                      </Link>
                    )}
                  </Column>
                );
              })}
            </div>
          </div>
          <DragOverlay dropAnimation={null}>{active ? <LeadCardView card={active} onMove={() => {}} overlay /> : null}</DragOverlay>
        </DndContext>
      </div>

      {/* Phones and tablets: one stage at a time (nothing scrolls sideways). */}
      <div className="flex flex-col gap-3 xl:hidden">
        <FilterChips
          label="Stage"
          value={phoneStage}
          onChange={setPhoneStage}
          // Under a search or a chip, only the stages it found someone in (the chosen one stays).
          options={STAGES.filter((s) => !filtered || board.counts[s.key] > 0 || s.key === phoneStage).map((s) => ({ key: s.key, label: s.label, count: board.counts[s.key] }))}
        />
        <section aria-label={stageLabel(phoneStage)} className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {board.cards[phoneStage].length === 0 ? (
            filtered ? (
              <ElsewhereHint counts={board.counts} onPick={setPhoneStage} />
            ) : (
              <Empty stage={phoneStage} />
            )
          ) : (
            board.cards[phoneStage].map((card) => <LeadCardView key={card.id} card={card} onMove={(to) => move(card, to)} />)
          )}
          {more(phoneStage) > 0 &&
            (OPEN_STAGES.includes(phoneStage) ? (
              <Link href={leadsHref(view, { limit: view.limit + PAGE_SIZE })} scroll={false} className={moreLink}>
                Show {Math.min(more(phoneStage), PAGE_SIZE)} more
              </Link>
            ) : (
              <Link href={leadsHref(view, { view: "list", filters: { stage: phoneStage }, limit: 0 })} className={moreLink}>
                Show all {formatFull(board.counts[phoneStage])}
              </Link>
            ))}
        </section>
      </div>
    </>
  );
}

/** Rows each closed stage shows while Signed and Not interested share a column. */
const SHARED_COLUMN_ROWS = 6;

const moreLink =
  "self-start rounded-full px-2.5 py-1 text-xs font-semibold text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring";

/**
 * A stage: its name and count stay at the top while its cards scroll (`fill`: an open stage, as
 * tall as the board). The whole column is where a dragged card drops; an empty one says so only
 * while a card is being dragged.
 */
function Column({
  stage,
  count,
  compact = false,
  fill = false,
  dragging = false,
  children,
}: {
  stage: Stage;
  count: number;
  compact?: boolean;
  fill?: boolean;
  dragging?: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const mark = STAGE_MARKS[stage];
  return (
    <section
      ref={setNodeRef}
      data-stage={stage}
      aria-labelledby={`col-${stage}`}
      className={cn(
        "flex flex-col rounded-2xl border border-transparent bg-muted/70 transition-colors dark:bg-muted/40",
        fill && "min-h-0",
        // A closed stage gets its own full-height column from 1800 wide.
        compact && "3xl:min-h-0",
        // Where a card would land: a dashed ink line and a lighter column (orange stays an accent).
        isOver && "border-dashed border-foreground/40 bg-card",
      )}
    >
      {/* A long name wraps in a narrow column rather than losing its end. */}
      <h2 id={`col-${stage}`} className="flex items-start gap-2 px-3.5 pt-3 pb-2 text-sm leading-5 font-semibold">
        <span aria-hidden className="mt-[5px] size-2.5 shrink-0 rounded-full" style={mark} />
        <span className="min-w-0 break-words">{stageLabel(stage)}</span>
        <span className="ml-auto text-muted-foreground tabular">{formatFull(count)}</span>
      </h2>
      <div
        className={cn(
          "flex flex-col gap-2 px-2 pb-2",
          fill && "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          compact && "gap-0.5 3xl:min-h-0 3xl:flex-1 3xl:overflow-y-auto 3xl:overscroll-contain",
        )}
      >
        {count === 0 && !compact ? (
          dragging ? (
            <p className="m-1 rounded-xl border border-dashed border-foreground/20 p-4 text-center text-xs text-muted-foreground">Drop here</p>
          ) : (
            <p className="px-1.5 py-1 text-xs text-muted-foreground">Nobody here</p>
          )
        ) : (
          children
        )}
      </div>
    </section>
  );
}

function DraggableCard({ card, onMove, tabStop }: { card: LeadCard; onMove: (to: Stage) => void; tabStop: boolean }) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: card.id, data: { card } });
  return <LeadCardView card={card} onMove={onMove} drag={{ setNodeRef, listeners }} dragging={isDragging} tabStop={tabStop} />;
}

/**
 * Signed and Not interested: who, a dot when they wrote and nobody has read it (those rows come
 * first), who has them, and since when. Open the lead to answer or to move it back.
 */
function ClosedRow({ card, tabStop, className }: { card: LeadCard; tabStop: boolean; className?: string }) {
  const unread = card.unread > 0;
  return (
    <Link
      href={`/leads/${card.id}`}
      title={card.name}
      data-board-item={card.id}
      tabIndex={tabStop ? undefined : -1}
      onClick={() => markOpened(card.id)}
      className={cn(
        "flex min-h-8 items-center gap-2 rounded-lg px-2 py-1 text-sm transition-colors hover:bg-card focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      <span className={cn("min-w-0 truncate", unread ? "font-semibold" : "font-medium")}>{card.name}</span>
      {unread && (
        <span className="size-2 shrink-0 rounded-full bg-brand">
          <span className="sr-only">{card.unread === 1 ? "an unread reply" : `${card.unread} unread replies`}</span>
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {card.stageKnown && <span className="text-xs text-muted-foreground">{card.stageChangedLabel}</span>}
        {card.assigned && <Assignee name={card.assigned.name} className="size-5 text-[0.625rem]" />}
      </span>
    </Link>
  );
}

/** On a phone, a stage with no matches says where the matches are. */
function ElsewhereHint({ counts, onPick }: { counts: Record<Stage, number>; onPick: (s: Stage) => void }) {
  const where = STAGES.filter((s) => counts[s.key] > 0);
  return (
    <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground md:col-span-2">
      None here.{" "}
      {where.map((s, i) => (
        <span key={s.key}>
          {i > 0 && ", "}
          <button type="button" onClick={() => onPick(s.key)} className="font-semibold text-foreground underline underline-offset-4">
            {formatFull(counts[s.key])} in {s.label}
          </button>
        </span>
      ))}
      .
    </p>
  );
}

function Empty({ stage }: { stage: Stage }) {
  const text: Record<Stage, string> = {
    new: "No new leads right now. New form entries show up here within a minute.",
    contacted: "Nobody is waiting here.",
    thinking: "Nobody is thinking it over right now.",
    getting_license: "Nobody is getting their license right now.",
    signed: "No sign-ups yet.",
    not_interested: "Nobody here.",
  };
  return <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground md:col-span-2">{text[stage]}</p>;
}
