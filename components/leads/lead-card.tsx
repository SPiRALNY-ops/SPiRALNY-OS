"use client";

import { useRef } from "react";
import Link from "next/link";
import { CalendarClock, EllipsisVertical, Mail, MessageSquare, Phone, TriangleAlert, Zap } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { daysInLabel, formatPhone, initials } from "@/lib/leads/format";
import { STAGES, type LeadCard, type Stage } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { markOpened } from "./board-memory";
import { STAGE_MARKS } from "./stage-series";

/** When the last drag ended: the click that follows a drop must not also open the lead. */
export const dragGuard = { endedAt: 0 };

/** The next task, with an icon and a word when it's overdue or due today (never colour alone). */
export function NextTaskLine({ task, className, oneLine = false }: { task: NonNullable<LeadCard["nextTask"]>; className?: string; oneLine?: boolean }) {
  const late = task.due === "overdue";
  const Icon = late ? TriangleAlert : CalendarClock;
  return (
    <p className={cn("flex min-w-0 items-start gap-1.5 text-xs", late ? "text-bad" : "text-muted-foreground", className)}>
      <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className={cn("min-w-0", oneLine && "truncate")}>
        <span className="font-semibold">{task.label}:</span> <span className={late ? "" : "text-foreground"}>{task.title}</span>
      </span>
    </p>
  );
}

/** The newest message, one line: who wrote it (when it was us) and the words, or what happened on a call. */
export function LastMessageLine({ card, className }: { card: LeadCard; className?: string }) {
  const m = card.lastMessage;
  if (!m) {
    const contact = card.email && card.email !== card.name ? card.email : card.phone && formatPhone(card.phone) !== card.name ? formatPhone(card.phone) : null;
    return contact ? <p className={cn("truncate text-[13px] text-muted-foreground", className)}>{contact}</p> : null;
  }
  // An automation's message (theirs or HighLevel's) wears a lightning mark instead of a channel.
  const Icon = m.automated ? Zap : m.channel === "call" ? Phone : m.channel === "sms" ? MessageSquare : Mail;
  const kind = m.channel === "call" ? "Call" : m.channel === "sms" ? "Text" : "Email";
  const unread = card.unread > 0 && m.direction === "in";
  return (
    <p title={m.automated ? "Sent by an automation" : undefined} className={cn("flex min-w-0 items-center gap-1.5 text-[13px]", unread ? "text-foreground" : "text-muted-foreground", className)}>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="sr-only">{m.automated ? `Automated ${kind.toLowerCase()}` : kind}:</span>
      <span className={cn("min-w-0 truncate", unread && "font-medium")}>
        {m.by && `${m.by}: `}
        {m.text}
      </span>
    </p>
  );
}

/**
 * "Move to…": the way to change a stage by keyboard, on a phone, or without dragging. A moved card is
 * drawn again in its new stage (where the board puts the focus), so the menu doesn't hand the focus
 * back to this card's old button.
 */
export function MoveMenu({ card, onMove, tabIndex, className }: { card: LeadCard; onMove: (to: Stage) => void; tabIndex?: number; className?: string }) {
  const moved = useRef(false);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          tabIndex={tabIndex}
          aria-label={`Move ${card.name} to another stage`}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-muted",
            className,
          )}
        >
          <EllipsisVertical aria-hidden className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56"
        onCloseAutoFocus={(e) => {
          if (moved.current) e.preventDefault();
          moved.current = false;
        }}
      >
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {STAGES.filter((s) => s.key !== card.stage).map((s) => (
          <DropdownMenuItem
            key={s.key}
            onSelect={() => {
              moved.current = true;
              onMove(s.key);
            }}
          >
            <span aria-hidden className="size-2.5 rounded-full" style={STAGE_MARKS[s.key]} />
            {s.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The assigned person's initials in a small circle (their name is said and shown on hover). */
export function Assignee({ name, className }: { name: string; className?: string }) {
  return (
    <span title={`Assigned to ${name}`} className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[0.6875rem] font-semibold text-foreground", className)}>
      <span aria-hidden>{initials(name)}</span>
      <span className="sr-only">Assigned to {name}</span>
    </span>
  );
}

/**
 * One lead on the board: the name (it opens the lead), a dot when they wrote and nobody has read it,
 * how long in this stage and who has them; their last message and when; the next task, if any. On
 * the board the whole card can be dragged (`drag` carries dnd-kit's pointer listeners; the card
 * itself is not a control, so the link and the menu inside it stay separate, focusable things). On the
 * wide board only one card per stage is a Tab stop (`tabStop`); the arrow keys go from card to card.
 */
export function LeadCardView({
  card,
  onMove,
  drag,
  dragging = false,
  overlay = false,
  tabStop = true,
}: {
  card: LeadCard;
  onMove: (to: Stage) => void;
  drag?: { setNodeRef: (el: HTMLElement | null) => void; listeners: Record<string, unknown> | undefined };
  dragging?: boolean;
  overlay?: boolean;
  tabStop?: boolean;
}) {
  const task = card.nextTask;
  const late = task?.due === "overdue";
  return (
    <article
      ref={drag?.setNodeRef}
      {...(drag?.listeners ?? {})}
      aria-label={card.name}
      className={cn(
        "group @container relative flex flex-col gap-1 rounded-xl border bg-card px-3 py-2.5 transition-[border-color,box-shadow]",
        "hover:border-foreground/25",
        drag && "touch-manipulation xl:cursor-grab",
        dragging && "opacity-40",
        overlay && "rotate-1 cursor-grabbing shadow-lg ring-1 ring-foreground/15",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Link
          href={`/leads/${card.id}`}
          title={card.name}
          className="min-w-0 truncate text-sm font-semibold after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
          draggable={false}
          data-board-item={overlay ? undefined : card.id}
          tabIndex={tabStop ? undefined : -1}
          onClick={(e) => {
            if (Date.now() - dragGuard.endedAt < 500) e.preventDefault();
            else markOpened(card.id);
          }}
        >
          {card.name}
        </Link>
        {card.unread > 0 && (
          <span className="size-2 shrink-0 rounded-full bg-brand">
            <span className="sr-only">{card.unread === 1 ? "an unread reply" : `${card.unread} unread replies`}</span>
          </span>
        )}
        {/* With a mouse, the days and initials step aside while "Move to…" shows (hover, focus, or its
            menu open), so it sits in the corner without covering them; at rest they line up with the
            date under them. */}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 [@media(hover:hover)]:transition-[margin] [@media(hover:hover)]:group-focus-within:mr-7 [@media(hover:hover)]:group-hover:mr-7 [@media(hover:hover)]:group-has-[[aria-expanded=true]]:mr-7">
          {/* How long in this stage (when that's known: not from HighLevel's import alone); left out
              on a narrow card, where the name needs the room. */}
          {card.stageKnown && (
            <span title={`In ${STAGES.find((s) => s.key === card.stage)?.label} since ${card.stageChangedLabel}`} className="text-xs text-muted-foreground @max-[17rem]:sr-only">
              <span className="sr-only">In this stage: </span>
              {card.daysInStage <= 0 ? "Today" : daysInLabel(card.daysInStage)}
            </span>
          )}
          {card.assigned && <Assignee name={card.assigned.name} />}
          {/* Above the link's full-card tap area. With a mouse it appears in the corner on hover or focus
              (taking no room otherwise: the days and initials step aside for it); on a touch screen it's
              always there, after them. */}
          <MoveMenu
            card={card}
            onMove={onMove}
            tabIndex={tabStop ? undefined : -1}
            className="relative z-10 -my-1 -mr-1.5 [@media(hover:hover)]:absolute [@media(hover:hover)]:top-2 [@media(hover:hover)]:right-2 [@media(hover:hover)]:my-0 [@media(hover:hover)]:mr-0 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 aria-expanded:opacity-100"
          />
        </span>
      </div>
      {(card.lastMessage || card.email || card.phone) && (
        <div className="flex min-w-0 items-center gap-2">
          <LastMessageLine card={card} className="min-w-0 flex-1" />
          {card.lastMessage && <span className="shrink-0 text-xs text-muted-foreground">{card.lastMessage.when}</span>}
        </div>
      )}
      {task && (
        <p title={task.title} className={cn("flex min-w-0 items-center gap-1.5 text-xs", late ? "font-semibold text-bad" : task.due === "today" ? "font-semibold" : "text-muted-foreground")}>
          {late ? <TriangleAlert aria-hidden className="size-3.5 shrink-0" /> : <CalendarClock aria-hidden className="size-3.5 shrink-0" />}
          <span className="min-w-0 truncate">
            <span className="sr-only">Next task, </span>
            {task.label}: <span className={late ? "" : "text-foreground"}>{task.title}</span>
          </span>
        </p>
      )}
    </article>
  );
}
