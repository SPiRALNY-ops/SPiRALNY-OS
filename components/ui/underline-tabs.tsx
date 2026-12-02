"use client";

import { useEdgeFade } from "@/components/analytics/scroll-row";
import { cn } from "@/lib/utils";

export type UnderlineTab<K extends string> = { key: K; label: React.ReactNode; count?: number; hidden?: boolean };

export const tabId = (base: string, key: string) => `${base}-tab-${key}`;
export const panelId = (base: string, key: string) => `${base}-panel-${key}`;

/**
 * Tabs drawn as words with an orange line under the chosen one. The row scrolls sideways (fading at
 * the hidden edge) when it doesn't fit. Arrow keys, Home and End move between tabs. The caller
 * renders each panel with `role="tabpanel"`, `id={panelId(base, key)}` and
 * `aria-labelledby={tabId(base, key)}`, keeping the others in the page but `hidden`.
 */
export function UnderlineTabs<K extends string>({
  label,
  base,
  tabs,
  value,
  onChange,
  className,
  size = "md",
}: {
  label: string;
  base: string;
  tabs: UnderlineTab<K>[];
  value: K;
  onChange: (key: K) => void;
  className?: string;
  size?: "sm" | "md";
}) {
  const [ref, fade] = useEdgeFade<HTMLDivElement>();
  const shown = tabs.filter((t) => !t.hidden);
  const move = (e: React.KeyboardEvent, i: number) => {
    const to =
      e.key === "ArrowRight" ? (i + 1) % shown.length : e.key === "ArrowLeft" ? (i - 1 + shown.length) % shown.length : e.key === "Home" ? 0 : e.key === "End" ? shown.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(shown[to].key);
    document.getElementById(tabId(base, shown[to].key))?.focus();
  };
  return (
    <div ref={ref} className={cn("no-scrollbar overflow-x-auto", fade, className)}>
      <div role="tablist" aria-label={label} className="flex min-w-max gap-5 border-b">
        {shown.map((t, i) => {
          const on = t.key === value;
          return (
            <button
              key={t.key}
              id={tabId(base, t.key)}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={panelId(base, t.key)}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(t.key)}
              onKeyDown={(e) => move(e, i)}
              className={cn(
                "relative -mb-px inline-flex items-center gap-1.5 border-b-2 whitespace-nowrap transition-colors",
                "focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                size === "sm" ? "h-9 text-sm" : "h-10 text-sm",
                on ? "border-brand font-semibold text-foreground" : "border-transparent font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
              {t.count !== undefined && t.count > 0 && (
                <span className={cn("rounded-full px-1.5 text-xs tabular", on ? "bg-foreground text-background" : "bg-muted text-muted-foreground")}>{t.count}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
