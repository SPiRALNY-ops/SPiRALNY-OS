"use client";

import { startTransition, useOptimistic, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, CheckCheck, ChevronDown, CircleDot, Mail, MessageSquareText, MoreHorizontal, Phone, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { assignLead, logContact, moveStage, removeLead, restoreLead } from "@/app/(os)/leads/actions";
import { startCall } from "@/app/(os)/leads/call-actions";
import { markConversationUnread, setConversationDone } from "@/app/(os)/leads/message-actions";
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
import { lastBoard } from "../board-memory";
import { STAGE_MARKS } from "../stage-series";
import { actionFailed, useLeadAction } from "../use-lead-action";
import { openComposer } from "../conversation/compose-bus";
import type { TagChoice } from "@/lib/leads/types";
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
 * Who they are and where they stand, across the top of their page. One row: their name; on the right
 * their stage, who has them, and one tap to call, text or email them. From `sm`, how they came in and
 * their tags (two below 2xl, the rest one click away): under the whole row when the buttons fit beside
 * the name, and straight under the name, before the buttons, when they don't.
 */
export function RecordHeader({
  rec,
  tagChoices,
  calling,
  team,
  viewerId,
}: {
  rec: LeadRecord;
  tagChoices: TagChoice[];
  /** Calls through Spiral NY's number: connected here, and the viewer's own cell (rung first). */
  calling?: { ready: boolean; myCell: string | null };
  team: Person[];
  viewerId: string;
}) {
  const card = rec.card;
  return (
    // On a phone: the name, then the stage and the ways to reach them; how they came in, the assignee
    // and the tags are under About. Below 52rem of header (a tablet, or a laptop with the sidebar open)
    // the buttons can't sit beside the name, so the name has its row and how they came in follows it.
    <header className="@container">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-2.5 @max-[52rem]:basis-full">
          <span aria-hidden className="hidden size-8 shrink-0 place-items-center rounded-full bg-brand-soft text-xs font-bold text-foreground sm:grid">
            {/* Someone known only by an email or a number: a person, not a stray letter. */}
            {card.name === "No name yet" || /[@\d(+]/.test(card.name) || initials(card.name) === "?" ? <UserRound className="size-4" /> : initials(card.name)}
          </span>
          <h1 className="line-clamp-2 min-w-0 text-lg leading-tight font-bold tracking-tight break-words sm:text-xl" title={card.name}>
            {card.name}
          </h1>
        </div>
        <div className="-mt-1 hidden min-w-0 basis-full flex-wrap items-center gap-x-2.5 gap-y-1 sm:flex sm:pl-[2.625rem] @min-[52rem]:order-last">
          <p className="text-[13px] text-muted-foreground">
            Came in {firstSeen(card.firstSeenLabel)}, {ORIGIN[rec.origin] ?? "into Spiral OS"}
          </p>
          <TagsRow personId={card.id} tags={rec.tags} choices={tagChoices} collapse />
        </div>
        <StageMenu id={card.id} stage={card.stage} />
        <span className="hidden sm:contents">
          <AssignMenu id={card.id} assigned={card.assigned} team={team} viewerId={viewerId} />
        </span>
        <span aria-hidden className="mx-0.5 hidden h-6 w-px bg-border xl:block" />
        <ContactActions id={card.id} name={card.name} phone={card.phone} email={card.email} calling={calling} needsReply={rec.needsReply} theyWrote={rec.theyWrote} />
      </div>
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
  tagChoices: TagChoice[];
  team: Person[];
  viewerId: string;
}) {
  const card = rec.card;
  return (
    <section aria-label="This lead" className="flex flex-col gap-2.5 border-b px-4 py-3 sm:hidden">
      <p className="text-[13px] text-muted-foreground">
        Came in {firstSeen(card.firstSeenLabel)}, {ORIGIN[rec.origin] ?? "into Spiral OS"}
      </p>
      <span>
        <AssignMenu id={card.id} assigned={card.assigned} team={team} viewerId={viewerId} />
      </span>
      <TagsRow personId={card.id} tags={rec.tags} choices={tagChoices} />
    </section>
  );
}

/** Their stage: a pill with its dot; the menu lists every stage with its dot (as "Move to…" does). */
function StageMenu({ id, stage }: { id: string; stage: Stage }) {
  const [shown, setShown] = useOptimistic(stage);
  const change = (to: Stage) => {
    if (to === shown) return;
    // From the stage on screen: a second change made before the first came back (actions run one
    // after another) moves on from the first, instead of being refused as someone else's move.
    const from = shown;
    startTransition(async () => {
      setShown(to);
      try {
        const r = await moveStage({ id, from, to });
        if (r && !r.ok) toast.error(r.error);
      } catch (error) {
        actionFailed(error);
      }
    });
  };
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Stage: ${STAGES.find((s) => s.key === shown)?.label}. Change it`} className={pill}>
          <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={STAGE_MARKS[shown]} />
          {STAGES.find((s) => s.key === shown)?.label}
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Stage</DropdownMenuLabel>
        {STAGES.map((s) => (
          <DropdownMenuItem key={s.key} onSelect={() => change(s.key)} aria-current={s.key === shown ? "true" : undefined}>
            <span aria-hidden className="size-2.5 rounded-full" style={STAGE_MARKS[s.key]} />
            {s.label}
            {s.key === shown && <Check aria-hidden className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Who on the team has this lead (anyone can change it): "Assign to me" first. */
function AssignMenu({ id, assigned, team, viewerId }: { id: string; assigned: Person | null; team: Person[]; viewerId: string }) {
  const { pending, run } = useLeadAction();
  const me = team.find((t) => t.id === viewerId);
  const assign = (userId: string) => {
    if (userId === (assigned?.id ?? "")) return;
    run(() => assignLead({ id, userId }));
  };
  // Someone who no longer has a login keeps showing until it's changed.
  const people = assigned && !team.some((t) => t.id === assigned.id) ? [assigned, ...team] : team;
  const avatar = (name: string) => (
    <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[0.625rem] font-semibold text-foreground">
      {initials(name)}
    </span>
  );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={pending}
          aria-label={assigned ? `Assigned to ${assigned.name}. Change it` : "Not assigned. Assign someone"}
          className={cn(pill, "max-w-56 font-medium", assigned && "pl-1.5 sm:pl-1.5")}
        >
          {assigned ? avatar(assigned.name) : <UserRound aria-hidden className="size-3.5 text-muted-foreground" />}
          <span className="truncate">{assigned ? (assigned.id === viewerId ? "You" : assigned.name) : "Not assigned"}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Assigned to</DropdownMenuLabel>
        {me && assigned?.id !== me.id && (
          <>
            <DropdownMenuItem onSelect={() => assign(me.id)}>
              {avatar(me.name)}
              Assign to me
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {people.map((t) => (
          <DropdownMenuItem key={t.id} onSelect={() => assign(t.id)} aria-current={t.id === assigned?.id ? "true" : undefined}>
            {avatar(t.name)}
            <span className="truncate">{t.id === viewerId ? `${t.name} (you)` : t.name}</span>
            {t.id === assigned?.id && <Check aria-hidden className="ml-auto" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => assign("")}>
          <UserRound aria-hidden className="text-muted-foreground" />
          Nobody
          {!assigned && <Check aria-hidden className="ml-auto" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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
  needsReply,
  theyWrote,
}: {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  calling?: { ready: boolean; myCell: string | null };
  needsReply: boolean;
  theyWrote: boolean;
}) {
  const [asking, setAsking] = useState<ContactChannel | null>(null);
  const [choosing, setChoosing] = useState(false);
  const router = useRouter();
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

  // Removed: back to the board as it was left, with Undo in the toast (no dead page to click away from).
  const remove = () =>
    run(() => removeLead({ id }), {
      onOk: () => {
        toast(`${name} was removed from Leads`, {
          action: { label: "Undo", onClick: () => undoRemove(id) },
        });
        // Replace, not push: Back from the board must not open the lead just removed.
        router.replace(lastBoard());
      },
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
            <DropdownMenuLabel className="text-xs text-muted-foreground">Log a contact made outside Spiral OS</DropdownMenuLabel>
            {CONTACT_CHANNELS.map((c) => (
              <DropdownMenuItem key={c.key} onSelect={() => setAsking(c.key)}>
                {c.key === "call" ? <Phone aria-hidden /> : c.key === "text" ? <MessageSquareText aria-hidden /> : <Mail aria-hidden />}
                {c.key === "call" ? "Log a call" : c.key === "text" ? "Log a text" : "Log an email"}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            {needsReply && (
              // Answered another way (a call, in person) or nothing to say: off "need a reply" until they write again.
              <DropdownMenuItem onSelect={() => run(() => setConversationDone({ id, done: true }), { onOk: () => toast.success("Marked as answered") })}>
                <CheckCheck aria-hidden />
                No reply needed
              </DropdownMenuItem>
            )}
            {/* Back on the board with its unread dot, for whoever picks it up next (only when they've written). */}
            {theyWrote && (
              <DropdownMenuItem onSelect={() => run(() => markConversationUnread({ id }), { onOk: () => toast.success("Marked unread") })}>
                <CircleDot aria-hidden />
                Mark as unread
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={remove}>
              <Trash2 aria-hidden className="self-start mt-0.5" />
              <span className="flex flex-col">
                Remove from Leads
                <span className="text-xs text-muted-foreground">Spam or a test</span>
              </span>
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
