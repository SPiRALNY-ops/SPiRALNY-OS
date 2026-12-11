"use client";

import { useTransition } from "react";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/leads/types";

/**
 * Something is being dragged or typed: the page's every-30-seconds refresh waits, so another
 * person's change never yanks a card or a half-written note out from under someone.
 */
const busy = { count: 0 };
export const isBusy = () => busy.count > 0;
export function holdRefresh(): () => void {
  busy.count++;
  let released = false;
  return () => {
    if (!released) busy.count--;
    released = true;
  };
}

/** What every failed save says, so a problem never passes silently. */
export function actionFailed(error: unknown) {
  // The action redirected (signed out, say): the router is already on its way, so nothing failed.
  try {
    unstable_rethrow(error);
  } catch {
    return;
  }
  if (unstable_isUnrecognizedActionError(error)) {
    // A new version of Spiral OS went live while this page was open: its buttons point at old code.
    toast("Spiral OS was just updated", {
      id: "updated",
      description: "Reload the page to keep working. Nothing you saved before is lost.",
      action: { label: "Reload", onClick: () => window.location.reload() },
      duration: Infinity,
    });
    return;
  }
  console.error(error);
  toast.error("That didn't save", { description: "Check your connection and try again." });
}

/**
 * Runs a Leads action in a transition (so `pending` can dim or disable its button) and shows its
 * error, if any, as a toast. The page re-renders with the change in the same round trip.
 */
export function useLeadAction() {
  const [pending, startTransition] = useTransition();
  function run<R extends ActionResult<object>>(
    action: () => Promise<R | { ok: false; error: string }>,
    opts: { onOk?: (result: Extract<R, { ok: true }>) => void; onError?: (result: Extract<R, { ok: false }>) => void } = {},
  ) {
    startTransition(async () => {
      try {
        const result = await action();
        if (!result) return; // a redirect (e.g. signed out): the router is already on its way
        if (result.ok) opts.onOk?.(result as Extract<R, { ok: true }>);
        else if (opts.onError) opts.onError(result as Extract<R, { ok: false }>);
        else toast.error(result.error);
      } catch (error) {
        actionFailed(error);
      }
    });
  }
  return { pending, run };
}
