"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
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
}: {
  personId: string;
  header: React.ReactNode;
  about: React.ReactNode;
  conversation: React.ReactNode;
  activity: React.ReactNode;
}) {
  const [pane, setPane] = useState<Pane>("conversation");
  const [side, setSide] = useState<"about" | "activity">("about");
  // Text and Email in the header bring the conversation into view wherever it is.
  useEffect(() => onCompose(personId, () => setPane("conversation")), [personId]);

  const base = `lead-${personId}`;
  const panel = (key: Pane) => ({ role: "tabpanel" as const, id: panelId(base, key), "aria-labelledby": tabId(base, key) });

  return (
    // Exactly the window's height (under the phone's top bar): the header stays, each column scrolls
    // on its own, and on a phone the composer sits at the bottom of the screen.
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col lg:h-dvh">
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
          { key: "activity", label: "Tasks and notes" },
        ]}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-4 p-3 sm:px-6 sm:py-4 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:p-6 xl:grid-cols-[280px_minmax(0,1fr)_320px] 2xl:grid-cols-[300px_minmax(0,1fr)_360px] 3xl:grid-cols-[minmax(380px,1fr)_minmax(0,2.4fr)_minmax(440px,1.2fr)]">
        <section
          {...panel("about")}
          className={cn("flex min-h-0 flex-col lg:order-2 xl:order-1", pane !== "about" && "max-lg:hidden", side !== "about" && "lg:max-xl:hidden")}
        >
          {/* 1024 to 1279: About or Activity in the right column. */}
          <h2 className="sr-only">About them</h2>
          <SideSwitch side={side} onChange={setSide} />
          <div className="relative min-h-0 flex-1 overflow-y-auto rounded-2xl border bg-card lg:overscroll-contain">{about}</div>
        </section>

        <section {...panel("conversation")} className={cn("flex min-h-0 flex-col lg:order-1 xl:order-2", pane !== "conversation" && "max-lg:hidden")}>
          {conversation}
        </section>

        <section
          {...panel("activity")}
          className={cn("flex min-h-0 flex-col lg:order-3", pane !== "activity" && "max-lg:hidden", side !== "activity" && "lg:max-xl:hidden")}
        >
          <h2 className="sr-only">Tasks, notes and history</h2>
          <SideSwitch side={side} onChange={setSide} />
          <div className="relative min-h-0 flex-1 overflow-y-auto rounded-2xl border bg-card lg:overscroll-contain">{activity}</div>
        </section>
      </div>
      <AutoRefresh />
    </div>
  );
}

/** Between 1024 and 1279 the right column holds About or Activity; this switches it. */
function SideSwitch({ side, onChange }: { side: "about" | "activity"; onChange: (s: "about" | "activity") => void }) {
  return (
    <div role="group" aria-label="Right column" className="mb-3 hidden gap-1 rounded-full bg-muted p-0.5 lg:max-xl:flex">
      {(["about", "activity"] as const).map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={side === k}
          onClick={() => onChange(k)}
          className={cn(
            "h-8 flex-1 rounded-full text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
            side === k ? "bg-card font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {k === "about" ? "About" : "Tasks and notes"}
        </button>
      ))}
    </div>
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
