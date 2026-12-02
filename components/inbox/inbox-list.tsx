import Link from "next/link";
import { Mail, MessageSquareText, Search, UserRound } from "lucide-react";
import type { InboxData } from "@/lib/leads/inbox";
import { inboxQuery, type InboxView } from "@/lib/messaging/inbox-params";
import { INBOX_FILTERS } from "@/lib/messaging/view";
import { cn } from "@/lib/utils";
import { FadeNav } from "./fade-row";

const EMPTY: Record<InboxView["filter"], string> = {
  open: "You're all caught up: nothing is waiting for a reply.",
  unread: "Nothing unread.",
  all: "No conversations yet. Emails and texts with leads show up here.",
  done: "Nothing marked done yet.",
};

/** The conversations, newest first, with the filters and search above them (links and a GET form: no script needed). */
export function InboxList({ data, view, selected }: { data: InboxData; view: InboxView; selected: string | null }) {
  const q = inboxQuery(view);
  return (
    <div className="flex flex-col gap-3">
      <FadeNav label="Show" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {INBOX_FILTERS.map((f) => {
          const on = view.filter === f.key;
          return (
            <Link
              key={f.key}
              href={`/inbox${inboxQuery(view, { filter: f.key })}`}
              aria-current={on ? "page" : undefined}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                on ? "bg-primary text-primary-foreground" : "border bg-card hover:bg-muted",
              )}
            >
              {f.label}
              <span className={cn("tabular text-xs", on ? "text-primary-foreground" : "text-muted-foreground")}>{data.counts[f.key]}</span>
            </Link>
          );
        })}
      </FadeNav>
      <div className="flex items-center gap-2">
        <form action="/inbox" className="relative min-w-0 flex-1" role="search">
          {view.filter !== "open" && <input type="hidden" name="f" value={view.filter} />}
          {view.mine && <input type="hidden" name="mine" value="1" />}
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <label htmlFor="inbox-q" className="sr-only">
            Search conversations
          </label>
          <input
            id="inbox-q"
            name="q"
            type="search"
            defaultValue={view.q}
            placeholder="Name, email, phone or words"
            className="h-9 w-full rounded-full border border-input bg-card pr-3 pl-9 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:bg-input/30"
          />
        </form>
        <Link
          href={`/inbox${inboxQuery(view, { mine: !view.mine })}`}
          className={cn(
            "inline-flex h-9 shrink-0 items-center rounded-full px-3.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
            view.mine ? "bg-primary text-primary-foreground" : "border bg-card hover:bg-muted",
          )}
        >
          Only mine
          <span className="sr-only">{view.mine ? " (on: showing only leads assigned to you)" : " (off)"}</span>
        </Link>
      </div>

      {data.rows.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {view.q ? `Nothing matches “${view.q}”.` : EMPTY[view.filter]}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {data.rows.map((r) => {
            const on = r.personId === selected;
            const Icon = r.channel === "email" ? Mail : MessageSquareText;
            return (
              <li key={r.personId}>
                <Link
                  href={`/inbox/${r.personId}${q}`}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "flex items-start gap-3 rounded-xl px-3 py-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                    on ? "bg-card shadow-xs ring-1 ring-border" : "hover:bg-card",
                  )}
                >
                  <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold">
                    {r.initials || <UserRound className="size-4 text-muted-foreground" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cn("truncate", r.unread ? "font-bold" : "font-semibold")}>{r.name}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{r.when}</span>
                    </span>
                    <span className="mt-0.5 flex items-start gap-1.5 text-sm text-muted-foreground">
                      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      <span className="sr-only">{r.channel === "email" ? "Email" : "Text"}{r.direction === "out" ? " sent" : ""}: </span>
                      <span className={cn("line-clamp-2 break-words", r.unread > 0 && "text-foreground")}>
                        {r.direction === "out" && <span className="font-semibold">Sent: </span>}
                        {r.snippet}
                      </span>
                    </span>
                    {r.assigned && <span className="mt-1 block truncate text-xs text-muted-foreground">With {r.assigned.name}</span>}
                  </span>
                  {r.unread > 0 && (
                    <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground tabular">
                      <span className="sr-only">Unread: </span>
                      {r.unread}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
