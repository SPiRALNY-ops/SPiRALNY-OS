"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bucketNote, shortDate } from "@/lib/analytics/range";
import type { BucketSize, SourceBucket } from "@/lib/analytics/types";
import { formatFull } from "@/lib/format";
import { ChartCard, Legend, PhoneRows } from "./chart-parts";
import { SourcePlot } from "./lazy-plots";
import type { SourceRow } from "./plots";
import { SOURCE_SERIES } from "./series";

type Row = SourceRow;

/** "Nov 23 – Nov 29", "Nov 23" for one day, with "(so far)" when the week or month isn't over. */
function periodWords(r: Row): string {
  const span = r.start === r.end ? r.label : `${shortDate(r.start)} – ${shortDate(r.end)}`;
  return r.tickNote === "so far" ? `${span} (so far)` : span;
}

/** What the notes under the bars mean, for the footer: only the ones the chart shows. */
function partialFooter(rows: Row[], size: BucketSize, through?: string): string | undefined {
  const unit = size === "week" ? "week" : "month";
  const first = rows.find((r) => r.tickNote && r.tickNote !== "so far");
  const parts: string[] = [];
  if (first) parts.push(`A lighter bar marked "${first.tickNote}" is a ${unit} the period only partly covers, so it counts fewer days.`);
  if (rows.some((r) => r.tickNote === "so far")) parts.push(`One marked "so far" is a ${unit} that isn't over yet.`);
  // Days after the last sync aren't zeros: nothing about them is on record yet.
  if (through && rows.some((r) => r.gap))
    parts.push(`Nothing after ${shortDate(through)} is on record yet: the forms and the lead sheet last synced then.`);
  return parts.length ? parts.join(" ") : undefined;
}

export function SourceChart({
  title,
  description,
  buckets,
  bucketSize,
  sample,
  noun,
  through,
}: {
  title: string;
  description: string;
  buckets: SourceBucket[];
  bucketSize: BucketSize;
  sample: boolean;
  noun: string;
  /** The last day on record, when the sources stop before the period ends: later periods show "—", not 0. */
  through?: string;
}) {
  const rows: Row[] = buckets.map((b) => {
    const visible = SOURCE_SERIES.filter((s) => b[s.key] > 0);
    const tickNote = bucketNote(b, bucketSize);
    return {
      ...b,
      gap: Boolean(through && b.start > through),
      partial: Boolean(tickNote),
      tickNote,
      __top: visible.at(-1)?.key ?? null,
      __total: SOURCE_SERIES.reduce((sum, s) => sum + b[s.key], 0),
    };
  });
  const totals = SOURCE_SERIES.map((s) => ({ ...s, total: rows.reduce((sum, r) => sum + r[s.key], 0) }));
  const grand = totals.reduce((s, t) => s + t.total, 0);

  const chart = (
    <div>
      <div className="mb-3">
        <Legend items={totals} />
      </div>
      <SourcePlot rows={rows} noun={noun} />
    </div>
  );

  // Periods after the last sync come last: one line for all of them in the table, never a row of zeros each.
  const known = rows.filter((r) => !r.gap);
  const gaps = rows.filter((r) => r.gap);
  const gapSpan =
    gaps.length === 0
      ? null
      : gaps.length === 1 && gaps[0].start === gaps[0].end
        ? gaps[0].label
        : `${shortDate(gaps[0].start)} – ${shortDate(gaps.at(-1)!.end)}`;

  const table = (
    <>
      <PhoneRows
        label={title}
        rows={[
          ...(gapSpan ? [{ key: "gap", label: gapSpan, figure: "—", detail: "Not on record yet" }] : []),
          ...[...known].reverse().map((r) => ({
            key: r.key,
            label: periodWords(r),
            figure: formatFull(r.__total),
            unit: noun,
            parts: SOURCE_SERIES.map((s) => ({ label: s.label, value: formatFull(r[s.key]) })),
          })),
        ]}
      />
      <div className="hidden max-h-[300px] overflow-auto sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Period</TableHead>
              {SOURCE_SERIES.map((s) => (
                // Source names wrap, so the table fits half a wide screen without scrolling sideways.
                <TableHead key={s.key} className="text-right whitespace-normal">
                  {s.label}
                </TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {known.map((r) => (
              <TableRow key={r.key}>
                <TableCell>{periodWords(r)}</TableCell>
                {SOURCE_SERIES.map((s) => (
                  <TableCell key={s.key} className="tabular text-right">
                    {formatFull(r[s.key])}
                  </TableCell>
                ))}
                <TableCell className="tabular text-right font-medium">{formatFull(r.__total)}</TableCell>
              </TableRow>
            ))}
            {gapSpan && (
              <TableRow>
                <TableCell>{gapSpan}</TableCell>
                <TableCell colSpan={SOURCE_SERIES.length + 1} className="text-right text-muted-foreground">
                  Not on record yet
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );

  return (
    <ChartCard
      title={title}
      description={
        <>
          {description} <span className="font-medium text-foreground">{formatFull(grand)} in total.</span>
        </>
      }
      sample={sample}
      chart={chart}
      table={table}
      footer={partialFooter(rows, bucketSize, through)}
    />
  );
}
