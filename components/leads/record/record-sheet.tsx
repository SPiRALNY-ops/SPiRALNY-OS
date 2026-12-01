"use client";

import { useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

const wideQuery = "(min-width: 640px)";
const subscribe = (cb: () => void) => {
  const mq = window.matchMedia(wideQuery);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

/**
 * A lead opened from the board: a sheet over it (right side on wide screens, from the bottom on a
 * phone). Closing it goes Back, so the board is exactly as it was, filters and all.
 */
export function RecordSheet({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const wide = useSyncExternalStore(subscribe, () => window.matchMedia(wideQuery).matches, () => true);
  // Only while the address is the lead's own. After Back, Next can keep the last lead in this slot
  // and bring it back on the next refresh (a teammate's change, an action on the board): the
  // address is /leads again then, so nothing shows.
  if (!/^\/leads\/[^/]+$/.test(pathname)) return null;
  return (
    <Sheet open onOpenChange={(open) => !open && router.back()}>
      <SheetContent
        side={wide ? "right" : "bottom"}
        // A toast's "Undo" sits outside the sheet; using it mustn't close the lead.
        onInteractOutside={(e) => {
          if ((e.target as Element | null)?.closest?.("[data-sonner-toaster]")) e.preventDefault();
        }}
        className={
          wide
            ? "w-full gap-0 overflow-y-auto p-5 sm:max-w-xl sm:p-6"
            : "max-h-[92svh] gap-0 overflow-y-auto rounded-t-2xl p-4 pt-5"
        }
      >
        <SheetTitle className="sr-only">Lead</SheetTitle>
        <SheetDescription className="sr-only">Where this lead stands, what to do next, and everything that happened.</SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  );
}
