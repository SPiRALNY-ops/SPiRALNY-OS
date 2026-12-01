"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { isBusy } from "./use-lead-action";

const EVERY_MS = 30_000;

/**
 * Several people work the board at once: every 30 seconds (while the tab is in view and nobody is
 * mid-drag or mid-sentence) the page re-reads Leads, so a teammate's move shows up on its own.
 * Coming back to the tab after a while refreshes straight away.
 */
export function AutoRefresh() {
  const router = useRouter();
  const last = useRef(0);
  useEffect(() => {
    last.current = Date.now();
    const tick = () => {
      // A dialog or menu is open: leave the page alone until it closes.
      const open = document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"]');
      if (document.visibilityState !== "visible" || isBusy() || open) return;
      if (Date.now() - last.current < EVERY_MS - 1000) return;
      last.current = Date.now();
      router.refresh();
    };
    const timer = window.setInterval(tick, EVERY_MS);
    const onVisible = () => document.visibilityState === "visible" && tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);
  return null;
}
