"use client";

import { Fragment, startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { markConversationRead } from "@/app/(os)/leads/message-actions";
import { groupAutomated } from "@/lib/messaging/conversation-format";
import type { Conversation, ConversationMessage } from "@/lib/messaging/view";
import type { Channel } from "@/lib/messaging/types";
import { Composer } from "./composer";
import { AutomatedRun, MessageItem } from "./message-item";

/** How many of the latest messages show before "Show earlier messages". */
const RECENT = 30;

/**
 * Every email, text and call with this lead, like a chat: oldest at the top, a line for each day,
 * opened at the newest; the composer stays at the bottom. On phones it's one screen tall (scroll the page
 * and the tabs stick above it, like a chat app). Opening it marks what they sent as read.
 */
export function ConversationPanel({ personId, conversation }: { personId: string; conversation: Conversation }) {
  const [showAll, setShowAll] = useState(false);
  const messages = conversation.messages;
  const hidden = showAll ? 0 : Math.max(0, messages.length - RECENT);
  const shown = messages.slice(hidden);
  const scroller = useRef<HTMLDivElement>(null);

  const marked = useRef(false);
  useEffect(() => {
    if (conversation.unread === 0 || marked.current) return;
    marked.current = true;
    startTransition(async () => {
      try {
        await markConversationRead({ id: personId });
      } catch {
        // Marking read is a nicety; the board still shows it as unread if this didn't save.
      }
    });
  }, [conversation.unread, personId]);

  // Open at the newest message, and follow new ones as they arrive (unless reading further up).
  const newest = messages.at(-1)?.id;
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [newest]);

  // Answer on the channel they last wrote on; otherwise texts when they can get them.
  const lastTheirs = [...messages].reverse().find((m) => m.direction === "in" && !m.isAutoReply && m.channel !== "call");
  const c = conversation.composer;
  const defaultChannel: Channel = (lastTheirs?.channel as Channel | undefined) ?? (c.sms.address && !c.sms.blocked ? "sms" : "email");

  return (
    <div className="flex h-[calc(100svh-8.5rem)] min-h-96 flex-col overflow-hidden rounded-2xl border bg-card lg:h-auto lg:min-h-0 lg:flex-1">
      <h2 className="sr-only">Conversation</h2>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5 lg:overscroll-contain"
      >
        {/* On a wide screen the thread is a reading column, so theirs and ours stay close. */}
        <div className="mx-auto h-full w-full max-w-[52rem]">
        {messages.length === 0 ? (
          <div className="flex h-full min-h-40 flex-col items-center justify-center gap-1 text-center">
            <p className="font-semibold">No messages yet</p>
            <p className="max-w-xs text-sm text-muted-foreground">Write the first text or email below. Calls and replies show up here too.</p>
          </div>
        ) : (
          <>
            {hidden > 0 && (
              <div className="mb-4 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    following.current = false;
                    setShowAll(true);
                  }}
                  className="inline-flex min-h-8 items-center rounded-full border bg-card px-3.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  Show {hidden} earlier {hidden === 1 ? "message" : "messages"}
                </button>
              </div>
            )}
            <ol aria-label="Messages, oldest first" className="flex flex-col gap-4">
              {byDay(groupAutomated(shown)).map(({ day, groups }) => (
                <Fragment key={day + groups[0][0].id}>
                  <li aria-hidden className="flex items-center gap-3 py-1 text-xs font-medium text-muted-foreground">
                    <span className="h-px flex-1 bg-border" />
                    {day}
                    <span className="h-px flex-1 bg-border" />
                  </li>
                  {groups.map((g) => (g.length === 1 ? <MessageItem key={g[0].id} m={g[0]} /> : <AutomatedRun key={g[0].id} messages={g} />))}
                </Fragment>
              ))}
            </ol>
          </>
        )}
        </div>
      </div>
      <div className="border-t bg-card p-3 sm:p-4">
        <div className="mx-auto w-full max-w-[52rem]">
          <Composer info={c} defaultChannel={defaultChannel} />
        </div>
      </div>
    </div>
  );
}

/** Messages (and folded automated runs) under a divider for each day, by the day the run started. */
function byDay(groups: ConversationMessage[][]): { day: string; groups: ConversationMessage[][] }[] {
  const out: { day: string; groups: ConversationMessage[][] }[] = [];
  for (const g of groups) {
    const day = g[0].day;
    const last = out.at(-1);
    if (last && last.day === day) last.groups.push(g);
    else out.push({ day, groups: [g] });
  }
  return out;
}
