"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { setLeaveGuard } from "./leave-guard";

/**
 * A page with unsaved work (the automation builder, a newsletter) asks before anything takes the
 * person away: the browser asks on a reload or a closed tab; a link inside Spiral OS (the sidebar, a
 * breadcrumb), Quick find, Sign out (`leave`) and Back wait for "Leave without saving?". Back: while
 * there are changes, a copy of this page's history entry sits on top, so Back lands on this same
 * page, takes the copy off and asks.
 */
export function useUnsavedChanges(dirty: boolean) {
  const router = useRouter();
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const copyOnTop = useRef(false);
  const afterPop = useRef<(() => void) | null>(null);
  const putCopy = () => {
    if (copyOnTop.current) return;
    history.pushState(history.state, "", location.href);
    copyOnTop.current = true;
  };
  /** Takes the copy off first (so Back from where they go is one step), then goes. */
  const leaveNow = (go: () => void) => {
    setLeaving(null);
    if (!copyOnTop.current) return go();
    copyOnTop.current = false;
    afterPop.current = go;
    history.back();
  };
  const stay = () => {
    setLeaving(null);
    if (dirty) putCopy();
  };
  useEffect(() => {
    const pop = () => {
      const go = afterPop.current;
      afterPop.current = null;
      if (go) return go();
      if (!copyOnTop.current) return;
      copyOnTop.current = false;
      setLeaving({ go: () => history.back() });
    };
    addEventListener("popstate", pop);
    return () => removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const here = location.href;
    if (!copyOnTop.current) {
      history.pushState(history.state, "", here);
      copyOnTop.current = true;
    }
    const off = setLeaveGuard((go) => setLeaving({ go }));
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
      e.preventDefault();
      e.stopPropagation(); // before Next's own link handler sees it
      const to = url.pathname + url.search + url.hash;
      setLeaving({ go: () => router.push(to) });
    };
    addEventListener("beforeunload", warn);
    document.addEventListener("click", click, true);
    return () => {
      off();
      removeEventListener("beforeunload", warn);
      document.removeEventListener("click", click, true);
      // Saved or discarded here (nothing to ask about now): the copy comes off, so Back is one step.
      if (copyOnTop.current && !afterPop.current && location.href === here) {
        copyOnTop.current = false;
        history.back();
      }
    };
  }, [dirty, router]);
  return { leaving, leaveNow, stay };
}

/** "Leave without saving?": save and leave, leave without saving, or stay. */
export function LeaveDialog({
  leaving,
  busy,
  description,
  saveLabel = "Save draft and leave",
  onSaveAndLeave,
  onDiscardAndLeave,
  onStay,
}: {
  leaving: { go: () => void } | null;
  busy: boolean;
  description: React.ReactNode;
  saveLabel?: string;
  onSaveAndLeave: (go: () => void) => void;
  onDiscardAndLeave: (go: () => void) => void;
  onStay: () => void;
}) {
  return (
    <Dialog open={leaving !== null} onOpenChange={(open) => !open && onStay()}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Leave without saving?</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-wrap gap-2 sm:justify-start">
          <Button disabled={busy} onClick={() => onSaveAndLeave(leaving!.go)}>
            {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
            {saveLabel}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onDiscardAndLeave(leaving!.go)}>
            Leave without saving
          </Button>
          <Button variant="ghost" onClick={onStay}>
            Stay
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
