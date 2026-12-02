"use client";

import { toast } from "sonner";
import type { SendOutcome } from "@/app/(os)/leads/message-actions";
import type { Channel } from "@/lib/messaging/types";

/** One toast that says plainly how a send went. */
export function reportSend(r: Extract<SendOutcome, { ok: true }>, channel: Channel, scheduledLabel?: string) {
  const what = channel === "email" ? "Email" : "Text";
  switch (r.status) {
    case "sent":
    case "delivered":
      toast.success(`${what} sent`);
      break;
    case "scheduled":
      toast.success(scheduledLabel ? `Scheduled for ${scheduledLabel}` : "Scheduled");
      break;
    case "held":
      toast(`Saved, not sent`, { description: r.note ?? undefined });
      break;
    case "queued":
    case "sending":
      toast(`${what} is waiting to go out`, { description: r.note ?? "It goes out in a few seconds." });
      break;
    case "unknown":
      toast.warning("Couldn't confirm it went out", { description: "It may have. Check the conversation in a minute before sending it again." });
      break;
    default:
      toast.error(`${what} not sent`, { description: r.note ?? undefined });
  }
}
