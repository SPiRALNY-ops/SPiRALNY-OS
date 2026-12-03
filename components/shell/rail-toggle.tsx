"use client";

import { useSyncExternalStore } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Folding the sidebar to a rail of icons (from 1024 wide), so the board and a lead's page get its
 * width. The choice lives in this browser (localStorage) and on <html data-rail>, which the CSS
 * `rail:` variant reads; RAIL_SCRIPT puts it back before the first paint, so nothing jumps. Until
 * someone chooses, a window narrower than 1440 starts folded (the board and a lead need the room).
 */
const KEY = "spiral-rail";
export const RAIL_SCRIPT = `try{var v=localStorage.getItem("${KEY}");if(v==="1"||(v===null&&innerWidth<1440))document.documentElement.dataset.rail="1"}catch(e){}`;

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const folded = () => document.documentElement.dataset.rail === "1";

export function RailToggle({ className }: { className?: string }) {
  const isFolded = useSyncExternalStore(subscribe, folded, () => false);
  const toggle = () => {
    const next = !folded();
    if (next) document.documentElement.dataset.rail = "1";
    else delete document.documentElement.dataset.rail;
    try {
      localStorage.setItem(KEY, next ? "1" : "0");
    } catch {
      // Private browsing: it still folds, just isn't remembered.
    }
    listeners.forEach((fn) => fn());
  };
  const label = isFolded ? "Show the sidebar's labels" : "Fold the sidebar to icons";
  return (
    <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} aria-pressed={isFolded} onClick={toggle} className={cn("hidden lg:inline-flex", className)}>
      {isFolded ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
    </Button>
  );
}
