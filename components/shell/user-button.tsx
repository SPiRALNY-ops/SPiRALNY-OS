"use client";

import { useId, useSyncExternalStore } from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { Check, LogOut, Monitor, Moon, Settings2, Sun } from "lucide-react";
import { signOut } from "@/app/sign-in/actions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { leave } from "./leave-guard";

const THEMES = [
  { key: "system", label: "Same as this device", Icon: Monitor },
  { key: "light", label: "Light", Icon: Sun },
  { key: "dark", label: "Dark", Icon: Moon },
] as const;
const noopSubscribe = () => () => {};

/**
 * Who's signed in, at the foot of the sidebar: a menu with the look (light, dark or the device's),
 * their alerts and signature, and Sign out (in the menu, so it's never one stray click away).
 */
export function UserButton({ name, detail, initials }: { name: string; detail: string | null; initials: string }) {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const current = mounted ? (theme ?? "system") : "system";
  const formId = useId();
  return (
    <>
      {/* Outside the menu (which is drawn elsewhere in the page); Sign out submits it. */}
      <form id={formId} action={signOut} className="hidden" />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="-m-1.5 flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring lg:rail:flex-none"
          >
            {/* Charcoal on orange is 4.7:1, so the initials stay readable. */}
            <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-brand text-xs font-bold text-[#252526]">
              {initials}
            </span>
            <span className="min-w-0 flex-1 lg:rail:sr-only">
              <span className="block truncate text-sm font-medium text-sidebar-foreground">{name}</span>
              {detail && <span className="block truncate text-xs text-sidebar-muted">{detail}</span>}
            </span>
            {/* Spoken after what's shown, so the button's name starts with the words on it. */}
            <span className="sr-only">, your menu</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-60">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Look</DropdownMenuLabel>
          {THEMES.map((t) => (
            <DropdownMenuItem key={t.key} onSelect={() => setTheme(t.key)} aria-current={current === t.key ? "true" : undefined}>
              <t.Icon aria-hidden />
              {t.label}
              {current === t.key && <Check aria-hidden className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/settings/you">
              <Settings2 aria-hidden />
              Alerts and signature
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => leave(() => (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit())}>
            <LogOut aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
