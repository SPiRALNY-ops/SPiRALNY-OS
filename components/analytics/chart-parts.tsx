"use client";

import { useState } from "react";
import { ChartColumn, Table2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatFull } from "@/lib/format";
import { RowFigure } from "./table-tools";

/** Tooltip in the dataviz style: values lead, series names follow, keyed by a short line. */
export function TooltipBox({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; value: number; color?: string }[];
}) {
  return (
    <div className="min-w-40 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-md">
      <p className={rows.length ? "mb-1.5 text-xs text-muted-foreground" : "text-xs text-muted-foreground"}>{title}</p>
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-2 text-sm">
            {r.color && <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: r.color }} />}
            <span className="tabular font-semibold">{formatFull(r.value)}</span>
            <span className="text-muted-foreground">{r.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Legend for two or more series: swatch + name + total. Text stays in text colours. */
export function Legend({ items }: { items: { label: string; color: string; total?: number }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: i.color }} />
          <span className="text-muted-foreground">{i.label}</span>
          {i.total !== undefined && <span className="tabular font-medium">{formatFull(i.total)}</span>}
        </li>
      ))}
    </ul>
  );
}

export function SampleBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border border-dashed border-brand/60 bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-foreground",
        className,
      )}
      title="Made-up numbers, shown until this source is connected"
    >
      Sample data
    </span>
  );
}

/** Card holding a chart with its table twin (the accessible view of the same numbers). */
export function ChartCard({
  title,
  description,
  sample,
  footer,
  chart,
  table,
}: {
  title: string;
  description?: React.ReactNode;
  sample: boolean;
  footer?: React.ReactNode;
  chart: React.ReactNode;
  table: React.ReactNode;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section className="flex min-w-0 flex-col rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <header className="mb-4 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-bold">{title}</h3>
            {sample && <SampleBadge />}
          </div>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        <div role="group" aria-label={`${title}: view`} className="flex shrink-0 rounded-full border p-0.5">
          {(
            [
              ["chart", ChartColumn, "Chart"],
              ["table", Table2, "Table"],
            ] as const
          ).map(([key, Icon, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              aria-label={`Show ${label.toLowerCase()}`}
              title={label}
              onClick={() => setView(key)}
              className={cn(
                "rounded-full p-1.5 text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                view === key ? "bg-primary text-primary-foreground" : "hover:text-foreground",
              )}
            >
              <Icon className="size-4" />
            </button>
          ))}
        </div>
      </header>
      <div className="min-w-0 flex-1">{view === "chart" ? chart : table}</div>
      {footer && <footer className="mt-3 text-xs text-muted-foreground">{footer}</footer>}
    </section>
  );
}

/** One row of a chart's table, as a phone list shows it. */
export type PhoneRow = {
  key: string;
  label: string;
  /** The figure the list leads with, on the right ("84" + "clicks"). */
  figure: string;
  unit?: string;
  /** The other figures, in one plain line under it: a sentence, or label-and-figure pairs. */
  detail?: string;
  parts?: { label: string; value: string }[];
};

/**
 * Below `sm` a chart's table is a list (no table scrolls sideways on a phone): the period on the
 * left, the main figure on the right, the other figures in one line under it. From `sm` the table
 * itself shows (`hidden sm:block` on its wrapper).
 */
export function PhoneRows({ rows, label }: { rows: PhoneRow[]; label: string }) {
  return (
    <ul aria-label={label} className="divide-y sm:hidden">
      {rows.map((r) => (
        <li key={r.key} className="py-2.5 first:pt-0 last:pb-0">
          <div className="flex items-baseline justify-between gap-3">
            <p className="min-w-0 text-sm font-medium">{r.label}</p>
            <RowFigure value={r.figure} unit={r.unit} />
          </div>
          {r.detail && <p className="mt-0.5 text-xs text-muted-foreground tabular">{r.detail}</p>}
          {r.parts && (
            <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs">
              {r.parts.map((part, i) => (
                <span key={part.label}>
                  {i > 0 && <span className="sr-only">, </span>}
                  <span className="text-muted-foreground">{part.label}</span> <span className="font-medium tabular">{part.value}</span>
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
