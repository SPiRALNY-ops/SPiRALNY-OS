"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, FileText, Search } from "lucide-react";
import { findLeads, type FoundLead } from "@/app/(os)/find-actions";
import { SETTINGS_GROUPS } from "@/components/settings/settings-nav";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { STAGE_MARKS } from "@/components/leads/stage-series";
import { cn } from "@/lib/utils";
import { leave } from "./leave-guard";

const OPEN = "spiral:quick-find";
/** Opens quick find from anywhere (the sidebar's and the phone bar's buttons). */
export const openQuickFind = () => window.dispatchEvent(new Event(OPEN));

/** Every page, with words people might type for it. */
const PAGES: { href: string; label: string; also?: string }[] = [
  { href: "/leads", label: "Leads board", also: "pipeline cards" },
  { href: "/leads?view=list", label: "Leads list", also: "table" },
  { href: "/leads?show=reply", label: "Leads that need a reply", also: "answer inbox unread" },
  { href: "/leads?show=due", label: "Tasks due", also: "today overdue" },
  { href: "/analytics", label: "Analytics", also: "numbers report" },
  { href: "/onboarding", label: "Onboarding", also: "new agents welcome" },
  ...SETTINGS_GROUPS.flatMap((g) => g.items.map((i) => ({ href: i.href, label: `Settings: ${i.label}`, also: g.title ?? "" }))),
];

/** The pages whose names (or the words people use for them) match, at most 6. */
function pagesFor(q: string) {
  const words = q.trim().toLowerCase();
  if (!words) return PAGES.slice(0, 6);
  return PAGES.filter((p) => `${p.label} ${p.also ?? ""}`.toLowerCase().includes(words)).slice(0, 6);
}

/**
 * Quick find: ⌘K (Ctrl K), or "/" when you're not typing. Type a name, email or phone to open a
 * lead, or a page's name to go there. Arrow keys choose, Enter opens, Escape closes. Mounted once
 * in the shell; the buttons that open it send OPEN.
 */
export function QuickFind() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  // The leads found, and the words they were found for (a list for older words is never opened).
  const [found, setFound] = useState<{ words: string; leads: FoundLead[]; failed?: boolean }>({ words: "", leads: [] });
  // Enter pressed before the answer for these words came back: open the first result when it does.
  const enterWhenFound = useRef(false);
  const [active, setActive] = useState(0);
  const [searching, startSearch] = useTransition();
  const asked = useRef("");
  const listId = useId();
  // What had the focus when Find opened (it has no trigger of its own to hand the focus back to).
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const remember = () => {
      const now = document.activeElement;
      if (now instanceof HTMLElement && !now.closest("[data-quick-find]")) opener.current = now;
    };
    const show = () => {
      remember();
      setOpen(true);
    };
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        remember();
        setOpen((v) => !v);
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) {
        // Not over an open dialog or menu: "/" there belongs to it (or to nothing).
        e.preventDefault();
        remember();
        setOpen(true);
      }
    };
    window.addEventListener(OPEN, show);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener(OPEN, show);
      window.removeEventListener("keydown", key);
    };
  }, []);

  const go = useCallback(
    (href: string) => {
      enterWhenFound.current = false;
      setOpen(false);
      setQ("");
      setFound({ words: "", leads: [] });
      // A page with unsaved work (the builder) asks first.
      leave(() => router.push(href));
    },
    [router],
  );

  // Leads as you type (after a short pause), only the newest answer counts.
  useEffect(() => {
    const words = q.trim();
    if (words.length < 2) return;
    const t = setTimeout(() => {
      asked.current = words;
      startSearch(async () => {
        // A search that fails (the connection, a new deploy) says so here, never the error page.
        let r: Awaited<ReturnType<typeof findLeads>> | null = null;
        try {
          r = await findLeads({ q: words });
        } catch (error) {
          console.error(error);
        }
        if (asked.current !== words) return;
        const leads = r?.ok ? r.leads : [];
        setFound({ words, leads, failed: !r?.ok });
        if (enterWhenFound.current) {
          enterWhenFound.current = false;
          const href = leads[0] ? `/leads/${leads[0].id}` : pagesFor(words)[0]?.href;
          if (href) go(href);
        }
      });
    }, 150);
    return () => clearTimeout(t);
  }, [q, go]);

  const pages = useMemo(() => pagesFor(q), [q]);
  const words = q.trim();
  // While the newest answer is on its way the last list stays in view (no flicker), but Enter waits for it.
  const fresh = words.length < 2 || found.words === words;
  const shownLeads = words.length >= 2 ? found.leads : [];
  const items = [...shownLeads.map((l) => ({ key: `lead-${l.id}`, href: `/leads/${l.id}` })), ...pages.map((p) => ({ key: `page-${p.href}`, href: p.href }))];
  const at = Math.min(active, Math.max(items.length - 1, 0));

  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) {
          enterWhenFound.current = false;
          setQ("");
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-[15vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        data-quick-find
        // The focus goes back where it was; when that's gone (Find opened from the phone menu, which
        // closed as Find opened), to the page rather than to nothing.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const back = opener.current?.isConnected ? opener.current : document.getElementById("page");
          opener.current = null;
          back?.focus();
        }}
      >
        <DialogTitle className="sr-only">Find a lead or a page</DialogTitle>
        <DialogDescription className="sr-only">Type a name, email or phone, or a page. Arrow keys choose, Enter opens.</DialogDescription>
        <div className="flex items-center gap-2 border-b px-3">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              enterWhenFound.current = false;
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (!items.length) return;
                setActive((i) => (Math.min(i, items.length - 1) + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
              } else if (e.key === "Enter" && !fresh && (at < shownLeads.length || at === 0)) {
                // The list on screen is for the words before these: wait for the answer to them.
                e.preventDefault();
                enterWhenFound.current = true;
              } else if (e.key === "Enter" && items[at]) {
                e.preventDefault();
                go(items[at].href);
              }
            }}
            role="combobox"
            aria-expanded={items.length > 0}
            aria-controls={listId}
            aria-activedescendant={items.length ? optionId(at) : undefined}
            aria-autocomplete="list"
            aria-label="Find a lead or a page"
            placeholder="Name, email, phone or a page…"
            autoComplete="off"
            spellCheck={false}
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
          />
          {searching && <span className="text-xs text-muted-foreground">Looking…</span>}
        </div>
        <div className="max-h-[min(60vh,28rem)] overflow-y-auto p-1.5">
          <ul id={listId} role="listbox" aria-label="Results" className="flex flex-col">
            {shownLeads.length > 0 && <GroupLabel>Leads</GroupLabel>}
            {shownLeads.map((l, i) => (
              <Option key={l.id} id={optionId(i)} active={at === i} onPick={() => go(`/leads/${l.id}`)} onHover={() => setActive(i)}>
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={STAGE_MARKS[l.stage]} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{l.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{l.detail}</span>
                </span>
              </Option>
            ))}
            {pages.length > 0 && <GroupLabel>Go to</GroupLabel>}
            {pages.map((p, j) => {
              const i = shownLeads.length + j;
              return (
                <Option key={p.href} id={optionId(i)} active={at === i} onPick={() => go(p.href)} onHover={() => setActive(i)}>
                  <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{p.label}</span>
                </Option>
              );
            })}
          </ul>
          {q.trim().length >= 2 && !searching && fresh && found.failed ? (
            <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">
              Leads couldn&apos;t be searched just now. Check your connection and type again.
            </p>
          ) : (
            q.trim().length >= 2 &&
            !searching &&
            shownLeads.length === 0 &&
            pages.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">No lead or page matches “{q.trim()}”.</p>
          )}
        </div>
        <p className="flex items-center gap-3 border-t px-3 py-2 text-xs text-muted-foreground max-sm:hidden">
          <span className="inline-flex items-center gap-1">
            <CornerDownLeft aria-hidden className="size-3" /> opens
          </span>
          <span>↑ ↓ chooses</span>
          <span>Esc closes</span>
        </p>
      </DialogContent>
    </Dialog>
  );
}

const GroupLabel = ({ children }: { children: React.ReactNode }) => (
  <li role="presentation" className="px-2.5 pt-2 pb-1 text-xs font-semibold text-muted-foreground">
    {children}
  </li>
);

function Option({ id, active, onPick, onHover, children }: { id: string; active: boolean; onPick: () => void; onHover: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <li
      ref={ref}
      id={id}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onClick={onPick}
      className={cn("flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm", active && "bg-muted")}
    >
      {children}
    </li>
  );
}

const subscribe = () => () => {};
/**
 * The keys as this computer writes them (after hydration; the server can't know), and only where
 * there's a mouse or trackpad (so likely a keyboard): a phone shows no shortcut it can't press.
 */
export function useFindKeys(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (!matchMedia("(pointer: fine)").matches ? null : /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"),
    () => null,
  );
}

/** The sidebar's "Find…" button (and its keys); folded to an icon with the rail. */
export function QuickFindButton({ className }: { className?: string }) {
  const keys = useFindKeys();
  return (
    <button
      type="button"
      onClick={openQuickFind}
      title={keys ? `Find a lead or a page (${keys})` : "Find a lead or a page"}
      className={cn(
        "flex min-h-9 w-full items-center gap-2.5 rounded-lg border border-sidebar-border px-3 text-left text-sm text-sidebar-muted transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:rail:justify-center lg:rail:border-transparent lg:rail:px-0",
        className,
      )}
    >
      <Search aria-hidden className="size-4 shrink-0" />
      <span className="flex-1 lg:rail:sr-only">Find</span>
      {keys && <kbd className="font-sans text-xs lg:rail:hidden">{keys}</kbd>}
    </button>
  );
}

/** The phone bar's search button. */
export function QuickFindIcon() {
  return (
    <button
      type="button"
      onClick={openQuickFind}
      aria-label="Find a lead or a page"
      className="ml-auto inline-flex size-10 items-center justify-center rounded-full text-sidebar-foreground hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      <Search aria-hidden className="size-5" />
    </button>
  );
}
