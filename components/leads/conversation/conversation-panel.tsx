"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { markConversationRead } from "@/app/(os)/leads/message-actions";
import { groupAutomated } from "@/lib/messaging/conversation-format";
import type { Conversation } from "@/lib/messaging/view";
import type { Channel } from "@/lib/messaging/types";
import { Composer } from "./composer";
import { AutomatedRun, MessageItem } from "./message-item";

/** How many of the latest messages show before "Show earlier messages". */
const RECENT = 12;
/**
 * Every email and text with this lead, oldest at the top, newest just above the composer. Opening
 * it marks what they sent as read.
 */
export function ConversationPanel({ personId, conversation }: { personId: string; conversation: Conversation }) {
  const [showAll, setShowAll] = useState(false);
  const messages = conversation.messages;
  const hidden = showAll ? 0 : Math.max(0, messages.length - RECENT);
  const shown = messages.slice(hidden);

  const marked = useRef(false);
  useEffect(() => {
    if (conversation.unread === 0 || marked.current) return;
    marked.current = true;
    startTransition(async () => {
      try {
        await markConversationRead({ id: personId });
      } catch {
        // Marking read is a nicety; the Inbox still shows it as unread if this didn't save.
      }
    });
  }, [conversation.unread, personId]);

  // Answer on the channel they last wrote on; otherwise texts when they can get them.
  const lastTheirs = [...messages].reverse().find((m) => m.direction === "in" && !m.isAutoReply && m.channel !== "call");
  const c = conversation.composer;
  const defaultChannel: Channel = (lastTheirs?.channel as Channel | undefined) ?? (c.sms.address && !c.sms.blocked ? "sms" : "email");

  return (
    <section aria-labelledby={`conversation-${personId}`} className="flex flex-col gap-3">
      <h3 id={`conversation-${personId}`} className="text-base font-bold">
        Conversation
      </h3>
      {messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">No emails or texts yet. Write the first one below.</p>
      ) : (
        <>
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="inline-flex min-h-6 items-center self-center text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              Show {hidden} earlier {hidden === 1 ? "message" : "messages"}
            </button>
          )}
          <ol aria-label="Messages, oldest first" className="flex flex-col gap-4">
            {groupAutomated(shown).map((g) => (g.length === 1 ? <MessageItem key={g[0].id} m={g[0]} /> : <AutomatedRun key={g[0].id} messages={g} />))}
          </ol>
        </>
      )}
      <Composer info={c} defaultChannel={defaultChannel} />
    </section>
  );
}
