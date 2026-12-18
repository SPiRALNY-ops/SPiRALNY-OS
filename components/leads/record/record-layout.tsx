"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, TriangleAlert } from "lucide-react";
import { panelId, tabId, UnderlineTabs } from "@/components/ui/underline-tabs";
import { cn } from "@/lib/utils";
import { onCompose } from "../conversation/compose-bus";
import { AutoRefresh } from "../auto-refresh";
import { lastBoard, takeOpened } from "../board-memory";

type Pane = "conversation" | "about" | "activity";

/**
 * A lead's page, laid out like HighLevel's contact page. From 1280 wide: three columns (who they are,
 * the conversation, then tasks, notes and history), each scrolling on its own inside a page exactly
 * the window's height. From 1024: the conversation beside one column that switches between About and
 * Activity. Narrower: one column at a time, chosen by the tabs under the header. One copy of each
 * column is on the page; only CSS and the chosen tab decide what shows.
 */
export function RecordLayout({
  personId,
  header,
  about,
  conversation,
  activity,
  tasks,
}: {
  personId: string;
  header: React.ReactNode;
  about: React.ReactNode;
  conversation: React.ReactNode;
  activity: React.ReactNode;
  /** Open tasks, and how many are overdue: shown on the "Tasks and notes" tab where that column is hidden. */
  tasks: { open: number; overdue: number };
}) {
  const [pane, setPane] = useState<Pane>("conversation");
  const [side, setSide] = useState<"about" | "activity">("about");
  // Text and Email in the header bring the conversation into view wherever it is.
  useEffect(() => onCompose(personId, () => setPane("conversation")), [personId]);
  // "R" (when not typing) goes to the reply box, as in mail apps.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "r" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      jumpToReply(personId, () => setPane("conversation"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [personId]);

  const base = `lead-${personId}`;
  const panel = (key: Pane) => ({ role: "tabpanel" as const, id: panelId(base, key), "aria-labelledby": tabId(base, key) });

  return (
    // Exactly the window's height (under the phone's top bar): the header stays, each column scrolls
    // on its own, and on a phone the composer sits at the bottom of the screen.
    <div data-lead-page className="flex h-[calc(100dvh-3.5rem)] flex-col lg:h-dvh">
      {/* For the keyboard: straight to the reply box, past the header, About and the messages. */}
      <a
        href={`#body-${personId}`}
        onClick={(e) => {
          e.preventDefault();
          jumpToReply(personId, () => setPane("conversation"));
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-1/2 focus:z-50 focus:-translate-x-1/2 focus:rounded-full focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Jump to the reply box (R)
      </a>
      <div className="flex shrink-0 items-start gap-2 border-b bg-background py-2.5 pr-4 pl-2 sm:pr-6 sm:pl-3 lg:pl-4">
        <BackToLeads personId={personId} />
        <div className="min-w-0 flex-1">{header}</div>
      </div>

      {/* Below 1024: which column shows. */}
      <UnderlineTabs
        label="Show"
        base={base}
        className="shrink-0 bg-background px-4 sm:px-6 lg:hidden"
        value={pane}
        onChange={setPane}
        tabs={[
          { key: "conversation", label: "Conversation" },
          { key: "about", label: "About" },
          { key: "activity", label: <ActivityLabel tasks={tasks} /> },
        ]}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-4 p-3 sm:px-6 sm:py-4 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:p-6 xl:grid-cols-[20rem_minmax(0,1fr)_300px] 2xl:grid-cols-[22rem_minmax(0,1fr)_360px] 3xl:grid-cols-[minmax(380px,1fr)_minmax(0,2.4fr)_minmax(440px,1.2fr)]">
        <section
          {...panel("about")}
          className={cn("flex min-h-0 flex-col lg:order-2 xl:order-1", pane !== "about" && "max-lg:hidden", side !== "about" && "lg:max-xl:hidden")}
        >
          {/* 1024 to 1279: About or Activity in the right column. */}
          <h2 className="sr-only">About them</h2>
          <SideSwitch side={side} onChange={setSide} tasks={tasks} />
          <div className="relative min-h-0 flex-1 overflow-y-auto rounded-2xl border bg-card lg:overscroll-contain">{about}</div>
        </section>

        {/* Below 1024 it fills the screen, so the reply box sits at the bottom even with no messages yet. */}
        <section {...panel("conversation")} className={cn("flex min-h-0 flex-col max-lg:flex-1 lg:order-1 xl:order-2", pane !== "conversation" && "max-lg:hidden")}>
          {conversation}
        </section>

        <section
          {...panel("activity")}
          className={cn("flex min-h-0 flex-col lg:order-3", pane !== "activity" && "max-lg:hidden", side !== "activity" && "lg:max-xl:hidden")}
        >
          <h2 className="sr-only">Tasks, notes and history</h2>
          <SideSwitch side={side} onChange={setSide} tasks={tasks} />
          <div className="relative min-h-0 flex-1 overflow-y-auto rounded-2xl border bg-card lg:overscroll-contain">{activity}</div>
        </section>
      </div>
      <AutoRefresh />
    </div>
  );
}

/** Focuses the reply box (after showing the conversation, on narrower screens). */
function jumpToReply(personId: string, show: () => void) {
  show();
  setTimeout(() => {
    const box = document.getElementById(`body-${personId}`);
    box?.scrollIntoView({ block: "nearest" });
    box?.focus({ preventScroll: true });
  }, 30);
}

/**
 * Between 1024 and 1279 the right column holds About or Activity; this switches it. Drawn like the
 * phone's tabs (an underline), since that's what it is; the buttons say which is showing.
 */
function SideSwitch({ side, onChange, tasks }: { side: "about" | "activity"; onChange: (s: "about" | "activity") => void; tasks: { open: number; overdue: number } }) {
  return (
    <div role="group" aria-label="Right column" className="mb-2 hidden gap-5 border-b lg:max-xl:flex">
      {(["about", "activity"] as const).map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={side === k}
          onClick={() => onChange(k)}
          className={cn(
            "-mb-px inline-flex h-9 items-center gap-1.5 border-b-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
            side === k ? "border-brand font-semibold text-foreground" : "border-transparent font-medium text-muted-foreground hover:text-foreground",
          )}
        >
          {k === "about" ? "About" : <ActivityLabel tasks={tasks} />}
        </button>
      ))}
    </div>
  );
}

/**
 * "Tasks and notes" with the open tasks counted, so a late one is seen from the conversation or About
 * (where the column is a tab). Overdue: a warning mark (spoken) and the number in the alert colour.
 */
function ActivityLabel({ tasks }: { tasks: { open: number; overdue: number } }) {
  return (
    <>
      Tasks and notes
      {/* The open count stays quiet; only the late ones wear the alert colour (never the whole count). */}
      {tasks.open > 0 && <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular">{tasks.open}</span>}
      {tasks.overdue > 0 && (
        <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-bad tabular">
          <TriangleAlert role="img" aria-label={`, ${tasks.overdue} late`} className="size-3.5" />
          <span aria-hidden>{tasks.overdue}</span>
        </span>
      )}
    </>
  );
}

/**
 * Back to the board exactly as it was left (its filters live in the address, so going back keeps
 * them). Opened from a shared link instead, it goes to Leads.
 */
function BackToLeads({ personId }: { personId: string }) {
  const router = useRouter();
  // Read once on arrival (the note is cleared as it's read; set only on true, so a second effect run keeps it).
  const fromBoard = useRef<string | null>(null);
  useEffect(() => {
    if (takeOpened(personId)) fromBoard.current = personId;
  }, [personId]);
  return (
    <Link
      href="/leads"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab gets plain Leads
        e.preventDefault();
        if (fromBoard.current === personId && window.history.length > 1) router.back();
        else router.push(lastBoard());
      }}
      aria-label="Back to Leads"
      title="Back to Leads"
      className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      <ArrowLeft aria-hidden className="size-5" />
    </Link>
  );
}
