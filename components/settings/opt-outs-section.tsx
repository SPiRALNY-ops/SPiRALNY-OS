"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { toast } from "sonner";
import { addOptOut, removeOptOut } from "@/app/(os)/settings/actions";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { OptOut, OptOutGroup } from "@/lib/messaging/admin";
import { OPT_OUTS_PAGE } from "@/lib/messaging/types";
import { formatPhone } from "@/lib/leads/format";
import { formatE164 } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { Panel, Section } from "./section";

type OptChannel = OptOut["channel"];
const CHANNEL: Record<OptChannel, { label: string; what: string }> = {
  email: { label: "Email", what: "emails" },
  sms: { label: "Texts", what: "texts" },
  call: { label: "Calls", what: "calls" },
};
const ORDER: OptChannel[] = ["email", "sms", "call"];
/** Why someone was stopped, as a sentence (the ones Marcel and OpsLabs can lift without asking them first). */
const WHY: Partial<Record<OptOut["reason"], string>> = {
  bounced: "An email to them bounced.",
  by_hand: "Someone on the team stopped them.",
  imported: "They opted out in HighLevel.",
};

const shown = (o: Pick<OptOut, "channel" | "address">) => (o.channel === "email" ? o.address : formatE164(o.address));
/** On New York's calendar, the same on the server and in any browser. */
const when = (at: string) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });

/**
 * Everyone who must not get email, texts or calls: one row per person (their name opens the lead),
 * what they're stopped from, why, since when. Add one by hand; Marcel and OpsLabs can lift one (never
 * a STOP; one they asked for themselves only when they've asked again).
 */
export function OptOutsSection({ data, q, page, canRemove }: { data: { groups: OptOutGroup[]; total: number }; q: string; page: number; canRemove: boolean }) {
  const [channel, setChannel] = useState<OptChannel>("email");
  const [address, setAddress] = useState("");
  const { pending, run } = useLeadAction();
  const from = (page - 1) * OPT_OUTS_PAGE;
  const pageHref = (n: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set("optq", q);
    if (n > 1) sp.set("page", String(n));
    const s = sp.toString();
    return `/settings/opt-outs${s ? `?${s}` : ""}`;
  };
  const people = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "person" : "people"}`;
  return (
    <Section
      id="opt-outs"
      title="Opt-outs"
      intro="Nothing is ever sent to these. People land here by replying STOP, unsubscribing, a bounced email, HighLevel's “do not disturb”, or by hand."
      info="A STOP lifts only when they text START to Spiral NY's number. Someone who unsubscribed or marked an email as spam is let back in only when they've asked to hear from Spiral NY again. Calls: Spiral OS won't ring a number that's on the list."
    >
      <Panel>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(() => addOptOut({ channel, address }), {
              onOk: () => {
                setAddress("");
                toast.success(`Added. No ${CHANNEL[channel].what} will go there.`);
              },
            });
          }}
          className="flex flex-wrap items-end gap-3 px-5 py-4"
        >
          <p className="w-full text-sm font-semibold md:w-auto md:self-center md:pr-4">Add one by hand</p>
          <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
            Stop
            <select value={channel} onChange={(e) => setChannel(e.target.value as OptChannel)} className={`${selectClass} w-32 text-foreground`}>
              {ORDER.map((c) => (
                <option key={c} value={c}>
                  {CHANNEL[c].label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-[13px] text-muted-foreground md:max-w-md">
            To
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={channel === "email" ? "Their email" : "Their phone number"}
              className="h-9 text-foreground"
            />
          </label>
          <Button type="submit" disabled={pending || !address.trim()}>
            Add
          </Button>
        </form>
      </Panel>

      <Panel
        id="opt-outs-list"
        title={
          data.total === 0 ? (q ? `Nobody matches “${q}”` : "Nobody on the list yet") : q ? `${people(data.total)} matching “${q}”` : `${people(data.total)} on the list`
        }
        description={data.total > OPT_OUTS_PAGE ? `${from + 1}–${Math.min(from + OPT_OUTS_PAGE, data.total)}, newest first.` : undefined}
        actions={
          <form action="/settings/opt-outs" className="relative w-72 max-w-full" role="search">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <label htmlFor="optq" className="sr-only">
              Search opt-outs
            </label>
            <input
              id="optq"
              name="optq"
              type="search"
              defaultValue={q}
              placeholder="Search a name, email or number"
              className="h-9 w-full rounded-full border border-input bg-card pr-3 pl-9 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:bg-input/30"
            />
          </form>
        }
      >
        {q && data.total === 0 && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-4 text-sm text-muted-foreground">
            No name, email or number on the list matches it.
            <Link href="/settings/opt-outs" className={pager}>
              <X aria-hidden className="size-4" />
              Clear the search
            </Link>
          </p>
        )}
        {data.groups.length > 0 && (
          <ul className="divide-y">
            {data.groups.map((g) => (
              <PersonRow key={g.key} group={g} canRemove={canRemove} />
            ))}
          </ul>
        )}
        {data.total > OPT_OUTS_PAGE && (
          <nav aria-label="Pages" className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
            {page > 1 ? (
              <Link href={pageHref(page - 1)} className={pager}>
                <ChevronLeft aria-hidden className="size-4" />
                Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="text-muted-foreground tabular">
              Page {page} of {Math.ceil(data.total / OPT_OUTS_PAGE)}
            </span>
            {from + OPT_OUTS_PAGE < data.total ? (
              <Link href={pageHref(page + 1)} className={pager}>
                Older
                <ChevronRight aria-hidden className="size-4" />
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </Panel>
    </Section>
  );
}

const pager =
  "inline-flex h-8 items-center gap-1 rounded-full border px-3 font-semibold transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring";

/** One person: who (their lead), what they're stopped from, why and since when. Always two lines tall. */
function PersonRow({ group: g, canRemove }: { group: OptOutGroup; canRemove: boolean }) {
  const name = g.person?.name ?? shown(g.optOuts[0]);
  const contact = g.person ? [g.person.email, g.person.phone ? formatPhone(g.person.phone) : null].filter((c) => c && c !== name).join(", ") : "";
  // Said on their own here, so in sentence case ("Replied STOP, unsubscribed"); the labels are mid-sentence words elsewhere.
  const reasons = [...new Set(g.optOuts.map((o) => o.label))].map((r, i) => (i === 0 ? r.charAt(0).toUpperCase() + r.slice(1) : r));
  const opts = [...g.optOuts].sort((a, b) => ORDER.indexOf(a.channel) - ORDER.indexOf(b.channel));
  const second = contact || (g.person ? "" : "Not a lead in Spiral OS");
  return (
    // Columns from 1280 (below, the name column would be squeezed beside the sidebar and Settings' list). Each column
    // stops growing at a readable width, so on an ultrawide the reason and date stay near the name.
    <li className="group/row grid items-center gap-x-6 gap-y-1.5 px-5 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_auto] xl:min-h-14 xl:grid-cols-[minmax(0,26rem)_minmax(0,15rem)_minmax(0,28rem)_7.5rem]">
      <div className="min-w-0">
        {g.person ? (
          <Link href={`/leads/${g.person.id}`} className="block truncate font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            {name}
          </Link>
        ) : (
          <span className="block truncate font-semibold">{name}</span>
        )}
        {/* Below 1280 the reason and date go here; from 1280 they have columns, and this line is their email or phone
            (none: the name sits in the middle of the row, beside the chips). */}
        <span className={cn("block h-4 truncate text-xs leading-4 text-muted-foreground", !second && "xl:hidden")}>
          <span className="xl:hidden">
            {reasons.join(", ")}, {when(g.at)}
          </span>
          <span className="max-xl:hidden">{second}</span>
        </span>
      </div>
      <ul aria-label="Stopped" className="flex flex-wrap gap-1.5">
        {opts.map((o) => (
          <ChannelChip key={o.channel + o.address} optOut={o} who={name} canRemove={canRemove} />
        ))}
      </ul>
      <span className="hidden truncate text-muted-foreground xl:block" title={reasons.join(", ")}>
        {reasons.join(", ")}
      </span>
      <span className="hidden text-muted-foreground tabular xl:block">{when(g.at)}</span>
    </li>
  );
}

/** "Texts": what they're stopped from; Marcel and OpsLabs can lift it (after saying what that means). */
function ChannelChip({ optOut: o, who, canRemove }: { optOut: OptOut; who: string; canRemove: boolean }) {
  const { pending, run } = useLeadAction();
  const [open, setOpen] = useState(false);
  const { label, what } = CHANNEL[o.channel];
  const liftable = canRemove && o.reason !== "stop";
  const theirChoice = o.reason === "unsubscribed" || o.reason === "complaint";
  const chip = "inline-flex h-6 items-center gap-1 rounded-full border bg-muted/60 pl-2.5 text-xs font-semibold";
  const title = `${label}: ${o.label}, ${when(o.at)}${o.channel === "email" ? "" : `, ${shown(o)}`}`;
  if (!liftable) {
    return (
      <li className={cn(chip, "pr-2.5")} title={title}>
        {label}
        <span className="sr-only">
          , {o.label}
          {o.reason === "stop" ? " (lifts when they text START)" : ""}
        </span>
      </li>
    );
  }
  return (
    <li className={cn(chip, "pr-0.5")} title={title}>
      {label}
      <span className="sr-only">, {o.label}</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Let ${who} get ${what} again`}
            className="-my-0.5 -mr-1 inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X aria-hidden className="size-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="flex w-80 flex-col gap-3 p-4 text-sm">
          <p>
            {theirChoice
              ? `They ${o.label} themselves. Let ${who} get ${what} again only if they've asked to hear from Spiral NY.`
              : `Let ${who} get ${what} again? ${WHY[o.reason] ?? `They were stopped: ${o.label}.`}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() =>
                run(() => removeOptOut({ channel: o.channel, address: o.address, theyAsked: theirChoice }), {
                  onOk: () => {
                    setOpen(false);
                    toast(`${who} can get ${what} again`);
                  },
                })
              }
            >
              {theirChoice ? `They asked: allow ${what}` : `Allow ${what}`}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </li>
  );
}
