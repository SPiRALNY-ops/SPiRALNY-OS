import Link from "next/link";
import { leadsHref, PAGE_SIZE, type LeadsView } from "@/lib/leads/params";
import { formatPhone } from "@/lib/leads/format";
import { LIST_SORTS, PLAN_LABELS, sourceLabel, stageLabel, type LeadCard, type ListData } from "@/lib/leads/types";
import { describeLead } from "@/lib/leads/format";
import { NextTaskLine } from "./lead-card";
import { ListControls } from "./list-controls";
import { STAGE_COLORS } from "./stage-series";

const dash = <span className="text-muted-foreground">—</span>;

/** The figure each sort is about, for the right side of a phone row. */
function sortFigure(card: LeadCard, sort: LeadsView["sort"]): { value: string; unit: string } {
  if (sort === "contact") return card.lastContactedLabel ? { value: card.lastContactedLabel, unit: "last contact" } : { value: "Never", unit: "contacted" };
  if (sort === "moved") return { value: card.stageChangedLabel, unit: "moved" };
  return { value: card.firstSeenLabel, unit: "came in" };
}

/** Every lead that matches, as rows: a table where all columns fit (xl), a list below that. */
export function LeadList({ data, view, stageCounts }: { data: ListData; view: LeadsView; stageCounts: Record<string, number> }) {
  const shown = data.rows.length;
  const sortLabel = LIST_SORTS.find((s) => s.key === view.sort)!.label.toLowerCase();
  return (
    <section aria-labelledby="list-title" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <header className="mb-3 flex flex-col gap-3">
        <h2 id="list-title" className="text-base font-bold">
          {data.total === 0 ? "No leads match" : `${data.total} ${data.total === 1 ? "lead" : "leads"}`}
          {view.filters.stage ? ` in ${stageLabel(view.filters.stage)}` : ""}
          <span className="font-normal text-muted-foreground">, {sortLabel}</span>
        </h2>
        <ListControls view={view} stageCounts={stageCounts} />
      </header>

      {data.total === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          Nothing here. Try another stage, or clear the search and filters.
        </p>
      ) : (
        <>
          {/* Phones to laptops: a list, sorted figure on the right, the rest on one plain line. */}
          <ul className="divide-y xl:hidden">
            {data.rows.map((card) => {
              const fig = sortFigure(card, view.sort);
              return (
                <li key={card.id} className="relative flex flex-col gap-1 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <Link
                      href={`/leads/${card.id}`}
                      scroll={false}
                      className="min-w-0 font-semibold break-words underline-offset-4 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {card.name}
                    </Link>
                    <span className="shrink-0 text-right text-sm whitespace-nowrap">
                      <span className="font-semibold">{fig.value}</span> <span className="text-muted-foreground">{fig.unit}</span>
                    </span>
                  </div>
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <StageDot stage={card.stage} />
                    <span>
                      {stageLabel(card.stage)}. {describeLead(card)}
                      {card.assigned ? `. Assigned to ${card.assigned.name}` : ""}
                    </span>
                  </p>
                  {card.nextTask && <NextTaskLine task={card.nextTask} />}
                </li>
              );
            })}
          </ul>

          {/* Wide screens: every column fits. */}
          <table className="hidden w-full text-sm xl:table">
            <caption className="sr-only">Leads, {sortLabel}</caption>
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">Name</th>
                <th scope="col" className="py-2 pr-3 font-medium">Stage</th>
                <th scope="col" className="py-2 pr-3 font-medium">Plan</th>
                <th scope="col" className="py-2 pr-3 font-medium">Source</th>
                <th scope="col" className="py-2 pr-3 font-medium">State</th>
                <th scope="col" className="py-2 pr-3 font-medium">Assigned</th>
                <th scope="col" className="py-2 pr-3 font-medium">Next task</th>
                <th scope="col" className="py-2 pr-3 font-medium">Came in</th>
                <th scope="col" className="py-2 font-medium">Last contact</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.rows.map((card) => (
                <tr key={card.id} className="relative align-top hover:bg-muted/40">
                  <td className="py-2.5 pr-3">
                    <Link
                      href={`/leads/${card.id}`}
                      scroll={false}
                      className="font-semibold underline-offset-4 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {card.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">{card.email ?? (card.phone ? formatPhone(card.phone) : null)}</div>
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      <StageDot stage={card.stage} />
                      {stageLabel(card.stage)}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">{card.plan ? PLAN_LABELS[card.plan] : dash}</td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">{card.source === "unknown" ? dash : sourceLabel(card.source)}</td>
                  <td className="py-2.5 pr-3">{card.state ?? dash}</td>
                  <td className="py-2.5 pr-3">{card.assigned?.name ?? dash}</td>
                  <td className="max-w-56 py-2.5 pr-3">{card.nextTask ? <NextTaskLine task={card.nextTask} /> : dash}</td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">{card.firstSeenLabel}</td>
                  <td className="py-2.5 whitespace-nowrap">{card.lastContactedLabel ?? <span className="text-muted-foreground">Never</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {data.total > shown && (
            <Link
              href={leadsHref(view, { limit: view.limit + PAGE_SIZE })}
              scroll={false}
              className="mt-3 inline-block rounded-full border px-3.5 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              Show {Math.min(data.total - shown, PAGE_SIZE)} more
            </Link>
          )}
        </>
      )}
    </section>
  );
}

function StageDot({ stage }: { stage: LeadCard["stage"] }) {
  const color = STAGE_COLORS[stage];
  return <span aria-hidden className="size-2 shrink-0 rounded-[3px] border" style={{ background: color ?? "transparent" }} />;
}
