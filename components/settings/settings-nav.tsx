"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEdgeFade } from "@/components/analytics/scroll-row";
import { cn } from "@/lib/utils";

type Item = { href: string; label: string };
export const SETTINGS_GROUPS: { title: string | null; items: Item[] }[] = [
  { title: null, items: [{ href: "/settings/you", label: "Alerts and signature" }] },
  {
    title: "Messages",
    items: [
      { href: "/settings/sending", label: "Sending" },
      { href: "/settings/templates", label: "Templates" },
      { href: "/settings/newsletters", label: "Newsletters" },
      { href: "/settings/calls", label: "Calls" },
    ],
  },
  {
    title: "Automations and forms",
    items: [
      { href: "/settings/automations", label: "Automations" },
      { href: "/settings/forms", label: "Forms" },
    ],
  },
  {
    title: "Leads",
    items: [
      { href: "/settings/tags", label: "Tags" },
      { href: "/settings/fields", label: "Lead fields" },
      { href: "/settings/opt-outs", label: "Opt-outs" },
    ],
  },
  {
    title: "Moving off HighLevel",
    items: [
      { href: "/settings/highlevel", label: "Bringing leads over" },
      { href: "/settings/cutover", label: "Switching over" },
    ],
  },
];

/** Settings used to be one long page; its old #links go to the page that has that part now. */
const OLD_HASHES: Record<string, string> = {
  sending: "/settings/sending",
  me: "/settings/you",
  templates: "/settings/templates",
  newsletters: "/settings/newsletters",
  calls: "/settings/calls",
  automations: "/settings/automations",
  forms: "/settings/forms",
  tags: "/settings/tags",
  fields: "/settings/fields",
  "opt-outs": "/settings/opt-outs",
  highlevel: "/settings/highlevel",
};

const at = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * The Settings pages: a list beside the page from 1024 wide (grouped), a row of links that scrolls
 * sideways on narrower screens (the current one kept in view).
 */
export function SettingsNav({ className }: { className?: string }) {
  const pathname = usePathname();
  const items = SETTINGS_GROUPS.flatMap((g) => g.items);
  const [rowRef, fade] = useEdgeFade<HTMLUListElement>();
  const current = useRef<HTMLAnchorElement>(null);
  // The chosen link in view with the one before it whole beside it (centring it cut its neighbour
  // mid-word at the edge); the fade then shows there's more on the right.
  useEffect(() => {
    const row = rowRef.current;
    const li = current.current?.parentElement;
    if (!row || !li) return;
    const prev = li.previousElementSibling;
    const from = (prev ?? li).getBoundingClientRect().left - row.getBoundingClientRect().left - parseFloat(getComputedStyle(row).paddingLeft);
    row.scrollLeft = prev ? row.scrollLeft + from : 0;
  }, [pathname, rowRef]);

  return (
    <nav aria-label="Settings" className={className}>
      <ul ref={rowRef} className={cn("-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:-mx-6 sm:px-6 lg:hidden", fade)}>
        {items.map((i) => {
          const on = at(pathname, i.href);
          return (
            <li key={i.href} className="shrink-0">
              <Link
                ref={on ? current : undefined}
                href={i.href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "inline-flex h-8 items-center rounded-full border px-3 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                  on ? "border-foreground bg-foreground font-semibold text-background" : "bg-card text-foreground hover:bg-muted",
                )}
              >
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="hidden flex-col gap-6 lg:flex">
        {SETTINGS_GROUPS.map((g) => (
          <div key={g.title ?? "you"}>
            {g.title && <p className="mb-1.5 px-3 text-xs font-semibold text-muted-foreground">{g.title}</p>}
            <ul className="flex flex-col gap-0.5">
              {g.items.map((i) => {
                const on = at(pathname, i.href);
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      aria-current={on ? "page" : undefined}
                      className={cn(
                        "relative flex min-h-9 items-center rounded-lg px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                        on
                          ? "bg-muted font-semibold text-foreground before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-brand"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      {i.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <OldLinks />
    </nav>
  );
}

/** An old "/settings#automations" link lands on Automations' own page. */
function OldLinks() {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    const to = OLD_HASHES[window.location.hash.slice(1)];
    if (to && to !== pathname) router.replace(to);
  }, [pathname, router]);
  return null;
}

/** Where /settings opens, when it's not an old link: one of the pages (it never shows itself). */
export function SettingsHome({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(OLD_HASHES[window.location.hash.slice(1)] ?? to);
  }, [router, to]);
  return null;
}
