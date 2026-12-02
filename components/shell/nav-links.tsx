"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Brain,
  ChartLine,
  ChevronRight,
  CreditCard,
  FileText,
  Funnel,
  House,
  Inbox,
  Phone,
  Settings,
  SquareCheckBig,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TOOLS, type ToolIcon } from "@/lib/tools";

const ICONS: Record<ToolIcon, LucideIcon> = {
  home: House,
  leads: Funnel,
  inbox: Inbox,
  analytics: ChartLine,
  billing: CreditCard,
  agents: Users,
  onboarding: SquareCheckBig,
  calls: Phone,
  documents: FileText,
  brain: Brain,
};

/** The tools, with the current one marked (reads the address, so it sits inside Suspense). */
export function NavLinks({ onNavigate, counts, settingsHref }: { onNavigate?: () => void; counts?: Partial<Record<string, number>>; settingsHref?: string }) {
  return <NavList pathname={usePathname()} onNavigate={onNavigate} counts={counts} settingsHref={settingsHref} />;
}

const isAt = (pathname: string | null, href: string) => pathname !== null && (pathname === href || pathname.startsWith(`${href}/`));

/**
 * The charcoal sidebar: the tools that work today, the plan's later tools folded under "Coming
 * soon", and Settings at the bottom. With no pathname (the prerendered shell, before the address
 * is known) nothing is marked yet.
 */
export function NavList({
  pathname,
  onNavigate,
  counts,
  settingsHref = "/settings",
}: {
  pathname: string | null;
  onNavigate?: () => void;
  /** Something waiting in a tool (on Leads: leads with a reply nobody has opened). */
  counts?: Partial<Record<string, number>>;
  /** Settings' first page for this person (Sending for Marcel and OpsLabs, their own alerts for the team). */
  settingsHref?: string;
}) {
  const live = TOOLS.filter((t) => t.live);
  const later = TOOLS.filter((t) => !t.live);
  const onLater = later.some((t) => isAt(pathname, `/${t.slug}`));
  const [openLater, setOpenLater] = useState(false);
  const showLater = openLater || onLater;

  return (
    <nav aria-label="Spiral OS tools" className="flex h-full flex-col gap-0.5">
      {live.map((tool) => {
        const n = counts?.[tool.slug] ?? 0;
        return (
          <NavItem key={tool.slug} href={`/${tool.slug}`} icon={ICONS[tool.icon]} active={isAt(pathname, `/${tool.slug}`)} onNavigate={onNavigate}>
            <span className="truncate">{tool.name}</span>
            {n > 0 && (
              <span className="ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-xs font-bold text-[#252526] tabular">
                {n}
                <span className="sr-only"> {n === 1 ? "unread reply" : "unread replies"}</span>
              </span>
            )}
          </NavItem>
        );
      })}

      <button
        type="button"
        aria-expanded={showLater}
        aria-controls="nav-later"
        onClick={() => setOpenLater((v) => !v)}
        className="mt-5 flex min-h-9 items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-sidebar-muted transition-colors hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <ChevronRight aria-hidden className={cn("size-3.5 transition-transform", showLater && "rotate-90")} />
        Coming soon
      </button>
      <div id="nav-later" hidden={!showLater} className="flex flex-col gap-0.5">
        {later.map((tool) => (
          <NavItem key={tool.slug} href={`/${tool.slug}`} icon={ICONS[tool.icon]} active={isAt(pathname, `/${tool.slug}`)} onNavigate={onNavigate} muted>
            <span className="truncate">{tool.name}</span>
          </NavItem>
        ))}
      </div>

      <div className="mt-auto pt-4">
        <NavItem href={settingsHref} icon={Settings} active={isAt(pathname, "/settings")} onNavigate={onNavigate}>
          Settings
        </NavItem>
      </div>
    </nav>
  );
}

function NavItem({
  href,
  icon: Icon,
  active,
  muted = false,
  onNavigate,
  children,
}: {
  href: string;
  icon: LucideIcon;
  active: boolean;
  muted?: boolean;
  onNavigate?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        active
          ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
          : muted
            ? "text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-accent",
      )}
    >
      {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-brand" />}
      <Icon aria-hidden className={cn("size-[18px] shrink-0", active && "text-brand")} />
      {children}
    </Link>
  );
}
