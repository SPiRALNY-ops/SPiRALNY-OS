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
import { leadsHref, PAGE_SIZE, type LeadsView } from "@/lib/leads/params";
import { OPEN_STAGES, STAGES, stageLabel, type BoardData, type LeadCard, type Stage } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { dragGuard, LeadCardView } from "./lead-card";
import { STAGE_COLORS } from "./stage-series";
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
      [to]: [{ ...card, stage: to, daysInStage: 0, stageChangedLabel: "Today" }, ...board.cards[to]],
    },
  };
}

// Drop where the pointer is; when it's between columns, the column the card overlaps most.
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

export function Board({ data, view }: { data: BoardData; view: LeadsView }) {
  const [board, addMove] = useOptimistic(data, applyMove);
  const [active, setActive] = useState<LeadCard | null>(null);
  const [phoneStage, setPhoneStage] = useState<Stage>(view.filters.stage ?? "new");
  const release = useRef<(() => void) | null>(null);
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

  return (
    <>
      {/* Wide screens: the board. */}
      <div className="hidden xl:block">
        <DndContext
          id="leads-board"
          sensors={sensors}
          collisionDetection={collision}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => {
            release.current?.();
            setActive(null);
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
          <div className="grid grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,0.85fr)] items-start gap-3">
            {OPEN_STAGES.map((stage) => (
              <Column key={stage} stage={stage} count={board.counts[stage]}>
                {board.cards[stage].map((card) => (
                  <DraggableCard key={card.id} card={card} onMove={(to) => move(card, to)} />
                ))}
                {more(stage) > 0 && (
                  <Link href={leadsHref(view, { limit: view.limit + PAGE_SIZE })} scroll={false} className={moreLink}>
                    Show {Math.min(more(stage), PAGE_SIZE)} more
                  </Link>
                )}
              </Column>
            ))}
            <div className="flex flex-col gap-3">
              {(["signed", "not_interested"] as const).map((stage) => (
                <Column key={stage} stage={stage} count={board.counts[stage]} compact>
                  {board.cards[stage].map((card) => (
                    <ClosedRow key={card.id} card={card} />
                  ))}
                  {board.counts[stage] > board.cards[stage].length && (
                    <Link href={leadsHref(view, { view: "list", filters: { stage }, limit: 0 })} className={moreLink}>
                      Show all {board.counts[stage]}
                    </Link>
                  )}
                </Column>
              ))}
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
          options={STAGES.map((s) => ({ key: s.key, label: s.label, count: board.counts[s.key] }))}
        />
        <section aria-label={stageLabel(phoneStage)} className="flex flex-col gap-2">
          {board.cards[phoneStage].length === 0 ? (
            <Empty stage={phoneStage} />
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
                Show all {board.counts[phoneStage]}
              </Link>
            ))}
        </section>
      </div>
    </>
  );
}

const moreLink =
  "self-start rounded-full border bg-card px-3.5 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring";

function Column({ stage, count, compact = false, children }: { stage: Stage; count: number; compact?: boolean; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const color = STAGE_COLORS[stage];
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={`col-${stage}`}
      className={cn(
        "flex min-h-40 flex-col gap-2 rounded-xl border border-transparent bg-muted/60 p-2 transition-colors",
        compact && "min-h-24",
        isOver && "border-ring bg-brand-soft",
      )}
    >
      <h2 id={`col-${stage}`} className="flex items-center gap-2 px-1 pt-1 text-sm font-bold">
        {color && <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />}
        <span className="min-w-0 truncate">{stageLabel(stage)}</span>
        <span className="ml-auto font-semibold text-muted-foreground tabular">{count}</span>
      </h2>
      {count === 0 && !compact ? <p className="px-1 pb-2 text-xs text-muted-foreground">Drop a lead here.</p> : children}
    </section>
  );
}

function DraggableCard({ card, onMove }: { card: LeadCard; onMove: (to: Stage) => void }) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: card.id, data: { card } });
  return <LeadCardView card={card} onMove={onMove} drag={{ setNodeRef, listeners }} dragging={isDragging} />;
}

/** Signed and Not interested: who, and since when. Open the lead to move it back. */
function ClosedRow({ card }: { card: LeadCard }) {
  return (
    <Link
      href={`/leads/${card.id}`}
      scroll={false}
      className="flex items-baseline justify-between gap-2 rounded-lg bg-card px-2.5 py-2 text-sm shadow-xs transition-colors hover:bg-background focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="min-w-0 truncate font-medium">{card.name}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{card.stageChangedLabel}</span>
    </Link>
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
  return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{text[stage]}</p>;
}
