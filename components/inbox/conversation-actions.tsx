"use client";

import { CheckCheck, MailOpen, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { markConversationUnread, setConversationDone } from "@/app/(os)/leads/message-actions";
import { Button } from "@/components/ui/button";
import { useLeadAction } from "@/components/leads/use-lead-action";

/** Done (off the "Needs reply" list until they write again), or back to unread. */
export function ConversationActions({ id, done }: { id: string; done: boolean }) {
  const { pending, run } = useLeadAction();
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => run(() => setConversationDone({ id, done: !done }), { onOk: () => toast(done ? "Back on Needs reply" : "Marked done") })}
      >
        {done ? <RotateCcw aria-hidden /> : <CheckCheck aria-hidden />}
        {done ? "Not done" : "Mark done"}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => run(() => markConversationUnread({ id }), { onOk: () => toast("Marked unread") })}
      >
        <MailOpen aria-hidden />
        Mark unread
      </Button>
    </>
  );
}
