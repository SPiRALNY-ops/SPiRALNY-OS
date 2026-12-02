import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { ArrowLeft, ExternalLink, Lock } from "lucide-react";
import { AutoRefresh } from "@/components/leads/auto-refresh";
import { ConversationPanel } from "@/components/leads/conversation/conversation-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { canSee, requireUser } from "@/lib/auth/session";
import { leadIdFrom } from "@/lib/leads/params";
import { conversationLead, inboxData, leadConversation } from "@/lib/leads/queries";
import { stageLabel } from "@/lib/leads/types";
import { inboxQuery, parseInboxParams } from "@/lib/messaging/inbox-params";
import { ConversationActions } from "./conversation-actions";
import { InboxList } from "./inbox-list";

type SP = Promise<Record<string, string | string[] | undefined>>;

/**
 * The Inbox: conversations on the left, the open one on the right (wide screens). On a phone the
 * list and the conversation are separate pages, with a way back. Read fresh on every visit.
 */
export function InboxPage({ searchParams, params }: { searchParams: SP; params: Promise<{ id: string }> | null }) {
  return (
    <Suspense fallback={<InboxSkeleton />}>
      <InboxContent searchParams={searchParams} params={params} />
    </Suspense>
  );
}

async function InboxContent({ searchParams, params }: { searchParams: SP; params: Promise<{ id: string }> | null }) {
  await connection();
  const user = await requireUser();
  if (!canSee(user, "leads")) {
    return (
      <div className="flex items-start gap-3 rounded-xl border bg-card p-5">
        <Lock aria-hidden className="mt-0.5 size-5 text-muted-foreground" />
        <p className="font-semibold">The Inbox isn&apos;t open to this login. Ask Marcel or OpsLabs.</p>
      </div>
    );
  }
  const view = parseInboxParams(await searchParams);
  const selected = params ? leadIdFrom((await params).id) : null;
  const [data, lead, conversation] = await Promise.all([
    inboxData(user.id, view),
    selected ? conversationLead(selected) : Promise.resolve(null),
    selected ? leadConversation(selected, user.id) : Promise.resolve(null),
  ]);
  const back = `/inbox${inboxQuery(view)}`;

  return (
    // One column below lg that can't grow past the screen: the filter chips scroll inside it instead.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] lg:items-start">
      <AutoRefresh />
      <div className={selected ? "hidden min-w-0 lg:block" : "min-w-0"}>
        <InboxList data={data} view={view} selected={selected} />
      </div>
      <section aria-label="Conversation" className={selected ? undefined : "hidden lg:block"}>
        {!selected ? (
          <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">Pick a conversation to read it and reply.</div>
        ) : !lead || !conversation ? (
          <div className="flex flex-col gap-3 rounded-2xl border bg-card p-5">
            <p className="font-semibold">This conversation isn&apos;t in Leads any more.</p>
            <Link href={back} className="text-sm font-semibold underline underline-offset-4">
              Back to the Inbox
            </Link>
          </div>
        ) : (
          <div className="flex flex-col gap-5 rounded-2xl border bg-card p-4 shadow-xs sm:p-6 lg:sticky lg:top-6">
            <Link
              href={back}
              className="inline-flex min-h-6 items-center gap-1.5 self-start text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring lg:hidden"
            >
              <ArrowLeft aria-hidden className="size-4" />
              All conversations
            </Link>
            <header className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-xl font-bold tracking-tight break-words">{lead.name}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {stageLabel(lead.stage)}
                  {lead.assigned ? `, with ${lead.assigned}` : ", not assigned yet"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <ConversationActions id={lead.id} done={lead.done} />
                <Link
                  href={`/leads/${lead.id}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border bg-card px-3.5 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                >
                  Open lead
                  <ExternalLink aria-hidden className="size-3.5" />
                </Link>
              </div>
            </header>
            <ConversationPanel personId={lead.id} conversation={conversation} />
          </div>
        )}
      </section>
    </div>
  );
}

function InboxSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the Inbox" className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-9 w-full rounded-full" />
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-16 w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="hidden h-96 rounded-2xl lg:block" />
    </div>
  );
}
