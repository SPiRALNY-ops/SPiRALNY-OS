"use client";

import { startTransition, useOptimistic, useState } from "react";
import Link from "next/link";
import { ChevronDown, CircleDot, Mail, MessageSquareText, MoreHorizontal, Phone, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { assignLead, logContact, moveStage, removeLead, restoreLead } from "@/app/(os)/leads/actions";
import { startCall } from "@/app/(os)/leads/call-actions";
import { markConversationUnread } from "@/app/(os)/leads/message-actions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CONTACT_CHANNELS,
  OUTCOME_LABELS,
  STAGES,
  type ContactChannel,
  type ContactOutcome,
  type LeadRecord,
  type Person,
  type Stage,
} from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { initials } from "@/lib/leads/format";
import { STAGE_MARKS } from "../stage-series";
import { actionFailed, useLeadAction } from "../use-lead-action";
import { openComposer } from "../conversation/compose-bus";
import { TagsRow } from "./tags-row";

const ORIGIN: Record<string, string> = {
  website: "from a website form",
  manual: "added by hand",
  highlevel: "from HighLevel",
  phone: "by text or call",
};

const pill =
  "inline-flex h-8 items-center gap-1.5 rounded-full border bg-card px-2.5 text-[13px] font-semibold transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring sm:px-3.5";

const firstSeen = (label: string) => (label === "Today" || label === "Yesterday" ? label.toLowerCase() : `on ${label}`);

/**
 * Who they are and where they stand, across the top of their page: name, how they came in, then their
 * stage, who has them and their tags; on the right, one tap to call, text or email them.
 */
export function RecordHeader({
  rec,
  tagChoices,
  calling,
  team,
  viewerId,
}: {
  rec: LeadRecord;
  tagChoices: { id: string; name: string; people: number }[];
  /** Calls through Spiral NY's number: connected here, and the viewer's own cell (rung first). */
  calling?: { ready: boolean; myCell: string | null };
  team: Person[];
  viewerId: string;
}) {
  const card = rec.card;
  return (
    // One row where there's room: who they are (with tags) on the left; stage, assignee and the ways to
    // reach them on the right. On a phone: the name, then the stage and the ways to reach them; how
    // they came in, the assignee and the tags are under About.
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-60 items-center gap-3">
        <span aria-hidden className="hidden size-9 shrink-0 place-items-center rounded-full bg-brand-soft text-[13px] font-bold text-foreground sm:grid">
          {card.name === "No name yet" || /[@\d]/.test(card.name.charAt(0)) ? "?" : initials(card.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg leading-tight font-bold tracking-tight sm:text-xl" title={card.name}>
            {card.name}
          </h1>
          <div className="mt-0.5 hidden flex-wrap items-center gap-x-2.5 gap-y-1 sm:flex">
            <p className="text-[13px] text-muted-foreground">
              Came in {firstSeen(card.firstSeenLabel)}, {ORIGIN[rec.origin] ?? "into Spiral OS"}
            </p>
            <TagsRow personId={card.id} tags={rec.tags} choices={tagChoices} />
          </div>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <StageSelect id={card.id} stage={card.stage} />
        <span className="hidden sm:contents">
          <AssignSelect id={card.id} assigned={card.assigned} team={team} viewerId={viewerId} />
        </span>
      </div>
      <span aria-hidden className="mx-0.5 hidden h-6 w-px bg-border xl:block" />
      <ContactActions id={card.id} name={card.name} phone={card.phone} email={card.email} calling={calling} />
    </header>
  );
}

/**
 * On a phone, what the header leaves out (how they came in, who has them, their tags) sits at the top
 * of About instead.
 */
export function PhoneLeadDetails({
  rec,
  tagChoices,
  team,
  viewerId,
}: {
  rec: LeadRecord;
  tagChoices: { id: string; name: string; people: number }[];
  team: Person[];
  viewerId: string;
}) {
  const card = rec.card;
  return (
    <section aria-label="This lead" className="flex flex-col gap-2.5 border-b px-4 py-3 sm:hidden">
      <p className="text-[13px] text-muted-foreground">
        Came in {firstSeen(card.firstSeenLabel)}, {ORIGIN[rec.origin] ?? "into Spiral OS"}
      </p>
      <AssignSelect id={card.id} assigned={card.assigned} team={team} viewerId={viewerId} />
      <TagsRow personId={card.id} tags={rec.tags} choices={tagChoices} />
    </section>
  );
}

function StageSelect({ id, stage }: { id: string; stage: Stage }) {
  const [shown, setShown] = useOptimistic(stage);
  const change = (to: Stage) =>
    startTransition(async () => {
      setShown(to);
      try {
        const r = await moveStage({ id, from: stage, to });
        if (r && !r.ok) toast.error(r.error);
      } catch (error) {
        actionFailed(error);
      }
    });
  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">Stage</span>
      <span
        aria-hidden
        className="pointer-events-none absolute left-3 size-2.5 rounded-full"
        style={{ background: STAGE_MARKS[shown] }}
      />
      <select
        value={shown}
        onChange={(e) => change(e.target.value as Stage)}
        className="h-8 appearance-none rounded-full border bg-card pr-8 pl-7 text-[13px] font-semibold transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      >
        {STAGES.map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 size-3.5 text-muted-foreground" />
    </label>
  );
}

/** Who on the team has this lead (anyone can change it). */
function AssignSelect({ id, assigned, team, viewerId }: { id: string; assigned: Person | null; team: Person[]; viewerId: string }) {
  const { pending, run } = useLeadAction();
  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">Assigned to</span>
      <UserRound aria-hidden className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
      <select
        value={assigned?.id ?? ""}
        disabled={pending}
        onChange={(e) => run(() => assignLead({ id, userId: e.target.value }))}
        className="h-8 max-w-52 appearance-none truncate rounded-full border bg-card pr-8 pl-7 text-[13px] font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      >
        <option value="">Not assigned</option>
        {/* Someone who no longer has a login keeps showing until it's changed. */}
        {assigned && !team.some((t) => t.id === assigned.id) && <option value={assigned.id}>{assigned.name}</option>}
        {team.map((t) => (
          <option key={t.id} value={t.id}>
            {t.id === viewerId ? `${t.name} (you)` : t.name}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 size-3.5 text-muted-foreground" />
    </label>
  );
}

/** Undo outlives this menu (it's gone once the lead shows as removed), so it calls the action itself. */
function undoRemove(id: string) {
  startTransition(async () => {
    try {
      const r = await restoreLead({ id });
      if (r && !r.ok) toast.error(r.error);
    } catch (error) {
      actionFailed(error);
    }
  });
}

const QUESTION: Record<ContactChannel, string> = {
  call: "How did the call go?",
  text: "Did the text go out?",
  email: "Did the email go out?",
};

/**
 * Call opens the phone's own app (tel:) and then asks how it went, so the history and "how fast
 * leads hear back" stay right. Text and Email write from Spiral OS (the composer, below). "Log a
 * contact" records a call, text or email made some other way.
 */
function ContactActions({
  id,
  name,
  phone,
  email,
  calling,
}: {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  calling?: { ready: boolean; myCell: string | null };
}) {
  const [asking, setAsking] = useState<ContactChannel | null>(null);
  const [choosing, setChoosing] = useState(false);
  const firstName = name.split(" ")[0] || "them";
  const { pending, run } = useLeadAction();
  const tel = phone ? (phone.length === 10 ? `+1${phone}` : phone) : null;
  const href: Record<ContactChannel, string | null> = {
    call: tel ? `tel:${tel}` : null,
    text: tel ? `sms:${tel}` : null,
    email: email ? `mailto:${email}` : null,
  };
  const save = (channel: ContactChannel, outcome: ContactOutcome) =>
    run(() => logContact({ id, channel, outcome }), {
      onOk: () => {
        setAsking(null);
        toast.success("Saved to their history");
      },
    });

  const remove = () =>
    run(() => removeLead({ id }), {
      onOk: () =>
        toast(`${name} was removed from Leads`, {
          action: { label: "Undo", onClick: () => undoRemove(id) },
        }),
    });
  const primary =
    "inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3 text-[13px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:px-4";
  // On a phone the three are icons (named for screen readers), so the row fits beside the stage.
  const word = (w: string) => <span className="max-sm:sr-only">{w}</span>;

  // "contents": the buttons are one group in the header's row; a follow-up question takes a row of its own under it.
  return (
    <div className="contents">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {href.call &&
          (calling?.ready ? (
            <button type="button" aria-expanded={choosing} onClick={() => setChoosing((v) => !v)} className={primary}>
              <Phone aria-hidden className="size-4" />
              {word("Call")}
            </button>
          ) : (
            <a href={href.call} onClick={() => setAsking("call")} className={primary}>
              <Phone aria-hidden className="size-4" />
              {word("Call")}
            </a>
          ))}
        {phone && (
          <button type="button" onClick={() => openComposer(id, "sms")} className={pill}>
            <MessageSquareText aria-hidden className="size-4" />
            {word("Text")}
          </button>
        )}
        {email && (
          <button type="button" onClick={() => openComposer(id, "email")} className={pill}>
            <Mail aria-hidden className="size-4" />
            {word("Email")}
          </button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="More actions" className={cn(pill, "w-8 justify-center px-0 sm:px-0")}>
              <MoreHorizontal aria-hidden className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>Made some other way</DropdownMenuLabel>
            {CONTACT_CHANNELS.map((c) => (
              <DropdownMenuItem key={c.key} onSelect={() => setAsking(c.key)}>
                {c.key === "call" ? <Phone aria-hidden /> : c.key === "text" ? <MessageSquareText aria-hidden /> : <Mail aria-hidden />}
                {c.key === "call" ? "Log a call" : c.key === "text" ? "Log a text" : "Log an email"}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            {/* Back on the board with its unread dot, for whoever picks it up next. */}
            <DropdownMenuItem onSelect={() => run(() => markConversationUnread({ id }), { onOk: () => toast.success("Marked unread") })}>
              <CircleDot aria-hidden />
              Mark as unread
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={remove}>
              <Trash2 aria-hidden />
              Remove from Leads (spam or a test)
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {choosing && href.call && (
        <div role="group" aria-label={`Call ${name}`} className="order-last flex basis-full flex-col gap-2 rounded-xl border bg-muted/50 p-3 text-sm">
          {calling?.myCell ? (
            <p>
              Spiral OS rings your cell, {calling.myCell.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3")}. Answer it and you&apos;re connected to{" "}
              {firstName}, from Spiral NY&apos;s number. The call is recorded and kept here.
            </p>
          ) : (
            <p>
              <Link href="/settings/you" className="font-semibold underline underline-offset-4">
                Add your cell
              </Link>{" "}
              to call from Spiral NY&apos;s number: Spiral OS rings it first, then connects you.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {calling?.myCell && (
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  run(() => startCall({ personId: id }), {
                    onOk: () => {
                      setChoosing(false);
                      toast.success("Ringing your phone", {
                        description: `Answer it to be connected to ${firstName}.`,
                      });
                    },
                  })
                }
                className="rounded-full bg-primary px-3.5 py-1.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
              >
                Ring my phone
              </button>
            )}
            <a
              href={href.call}
              onClick={() => {
                setChoosing(false);
                setAsking("call");
              }}
              className="rounded-full border bg-card px-3.5 py-1.5 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              Use this phone&apos;s app
            </a>
            <button
              type="button"
              onClick={() => setChoosing(false)}
              className="rounded-full px-3 py-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              Not now
            </button>
          </div>
        </div>
      )}

      {asking && (
        <div role="group" aria-label={QUESTION[asking]} className="order-last flex basis-full flex-wrap items-center gap-2 rounded-xl border bg-muted/50 p-3">
          <p className="w-full text-sm font-semibold sm:w-auto">{QUESTION[asking]}</p>
          {CONTACT_CHANNELS.find((c) => c.key === asking)!.outcomes.map((o) => (
            <button
              key={o}
              type="button"
              disabled={pending}
              onClick={() => save(asking, o)}
              className="rounded-full bg-primary px-3.5 py-1.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
            >
              {OUTCOME_LABELS[o]}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setAsking(null)}
            className="rounded-full px-3 py-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            Not now
          </button>
        </div>
      )}
    </div>
  );
}
