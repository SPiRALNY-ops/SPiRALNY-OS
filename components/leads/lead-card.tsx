"use client";

import Link from "next/link";
import { CalendarClock, EllipsisVertical, GripVertical, TriangleAlert } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { daysInLabel, describeLead, initials } from "@/lib/leads/format";
import { STAGES, type LeadCard, type Stage } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { STAGE_COLORS } from "./stage-series";

/** When the last drag ended: the click that follows a drop must not also open the lead. */
export const dragGuard = { endedAt: 0 };

/** The next task, with an icon and a word when it's overdue or due today (never colour alone). */
export function NextTaskLine({ task }: { task: NonNullable<LeadCard["nextTask"]> }) {
  const late = task.due === "overdue";
  const Icon = late ? TriangleAlert : CalendarClock;
  return (
    <p className={cn("flex min-w-0 items-start gap-1.5 text-xs", late ? "text-bad" : "text-muted-foreground")}>
      <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">
        <span className="font-semibold">{task.label}:</span> <span className={late ? "" : "text-foreground"}>{task.title}</span>
      </span>
    </p>
  );
}

/** "Move to…": the way to change a stage by keyboard, on a phone, or without dragging. */
export function MoveMenu({ card, onMove, className }: { card: LeadCard; onMove: (to: Stage) => void; className?: string }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Move ${card.name} to another stage`}
          className={cn(
            "-m-1 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-muted",
            className,
          )}
        >
          <EllipsisVertical aria-hidden className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {STAGES.filter((s) => s.key !== card.stage).map((s) => (
          <DropdownMenuItem key={s.key} onSelect={() => onMove(s.key)}>
            <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: STAGE_COLORS[s.key] ?? "transparent" }} />
            {s.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One lead on the board or in a stage list. The name opens the lead; "Move to…" changes its stage.
 * On the board the whole card can also be dragged (`drag` carries dnd-kit's pointer listeners; the
 * card itself is not a control, so the link and the menu inside it stay separate, focusable things).
 */
export function LeadCardView({
  card,
  onMove,
  drag,
  dragging = false,
  overlay = false,
}: {
  card: LeadCard;
  onMove: (to: Stage) => void;
  drag?: { setNodeRef: (el: HTMLElement | null) => void; listeners: Record<string, unknown> | undefined };
  dragging?: boolean;
  overlay?: boolean;
}) {
  return (
    <article
      ref={drag?.setNodeRef}
      {...(drag?.listeners ?? {})}
      aria-label={card.name}
      className={cn(
        "group relative flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs transition-shadow",
        drag && "touch-manipulation hover:shadow-sm xl:cursor-grab",
        dragging && "opacity-40",
        overlay && "rotate-1 cursor-grabbing shadow-lg ring-1 ring-ring/40",
      )}
    >
      <div className="flex items-start gap-1.5">
        {drag && <GripVertical aria-hidden className="mt-0.5 -ml-1 size-4 shrink-0 text-muted-foreground/60 group-hover:text-muted-foreground" />}
        <div className="min-w-0 flex-1">
          <Link
            href={`/leads/${card.id}`}
            scroll={false}
            className="font-semibold break-words underline-offset-4 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            draggable={false}
            onClick={(e) => {
              if (Date.now() - dragGuard.endedAt < 500) e.preventDefault();
            }}
          >
            {card.name}
          </Link>
          <p className="mt-0.5 text-xs text-muted-foreground">{describeLead(card)}</p>
        </div>
        {/* Above the link's full-card tap area. */}
        <MoveMenu card={card} onMove={onMove} className="relative z-10" />
      </div>
      {card.nextTask && <NextTaskLine task={card.nextTask} />}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {card.daysInStage <= 0 ? "In this stage since today" : `${daysInLabel(card.daysInStage)} in this stage`}
        </span>
        {card.assigned && (
          <span
            title={`Assigned to ${card.assigned.name}`}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[0.6875rem] font-semibold text-foreground"
          >
            <span aria-hidden>{initials(card.assigned.name)}</span>
            <span className="sr-only">Assigned to {card.assigned.name}</span>
          </span>
        )}
      </div>
    </article>
  );
}
