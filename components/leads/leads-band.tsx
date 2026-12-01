import { TriangleAlert } from "lucide-react";
import { dayLabel } from "@/lib/leads/format";
import { OPEN_STAGES, STAGES, stageLabel, type Headline } from "@/lib/leads/types";
import { formatFull, wholePercents } from "@/lib/format";
import { STAGE_COLORS } from "./stage-series";

/** One plain sentence about the open leads. */
function openSentence(parts: { label: string; n: number }[], total: number): string {
  if (total === 0) return "No open leads right now.";
  if (total === 1) return `The one open lead is in ${parts.find((p) => p.n === 1)!.label}.`;
  const ranked = [...parts].sort((a, b) => b.n - a.n);
  const [top, next] = ranked;
  if (next && next.n === top.n) return `${top.label} and ${next.label} hold the most, ${formatFull(top.n)} each.`;
  return top.n === total ? `All ${formatFull(total)} are in ${top.label}.` : `Most are in ${top.label}: ${formatFull(top.n)} of ${formatFull(total)}.`;
}

/**
 * The page's one bold moment, in spiralny.com's charcoal: how many new leads still wait for a first
 * call, text or email (counted from the day Leads went live: older leads may have been called from
 * HighLevel, which Spiral OS can't see yet), and a tall segmented bar of where the open leads stand.
 * Below it, a quiet row with today's tasks and this month's sign-ups.
 */
export function LeadsBand({ head }: { head: Headline }) {
  const parts = OPEN_STAGES.map((key) => ({ key, label: stageLabel(key), n: head.open[key], color: STAGE_COLORS[key]! }));
  const total = parts.reduce((s, p) => s + p.n, 0);
  const pcts = wholePercents(parts.map((p) => p.n));
  const since = dayLabel(head.since, head.today);

  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="waiting-label" className="hero-band rounded-2xl bg-[#252526] p-5 text-sidebar-foreground shadow-sm ring-1 ring-white/5 sm:p-7">
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:items-end">
          <div>
            <h2 id="waiting-label" className="text-sm font-medium text-sidebar-muted">
              New leads waiting for a first call
            </h2>
            <p className="mt-2 text-[3.5rem] leading-none font-semibold tracking-tight sm:text-[4.25rem]">{formatFull(head.waiting)}</p>
            <p className="mt-3 text-sm text-sidebar-muted">
              {head.waiting === 0 ? "Everyone new has heard from the team." : head.waiting === 1 ? "One person hasn't heard from the team yet." : `${formatFull(head.waiting)} people haven't heard from the team yet.`}{" "}
              Counted since {since === "Today" ? "today" : since}.
            </p>
          </div>

          {/* On phones the stage chips under the band already show these counts. */}
          <div className="hidden min-w-0 sm:block">
            <p className="text-sm font-medium text-sidebar-muted">Open leads by stage</p>
            <p className="mt-1 text-lg leading-snug font-semibold text-balance">{openSentence(parts, total)}</p>
            {total > 0 ? (
              <div role="list" aria-label="Open leads by stage" className="mt-4 flex h-7 w-full gap-[2px]">
                {parts.map((p, i) =>
                  p.n > 0 ? (
                    <div
                      key={p.key}
                      role="listitem"
                      tabIndex={0}
                      aria-label={`${p.label}: ${formatFull(p.n)}, ${pcts[i]}%`}
                      className="group relative flex h-full min-w-[3px] items-center rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#252526]"
                      style={{ flexGrow: p.n, flexBasis: 0, background: p.color }}
                    >
                      {p.n / total >= 0.12 && <span className="px-2 text-xs font-semibold text-[#141414]">{formatFull(p.n)}</span>}
                      <span
                        role="tooltip"
                        className="pointer-events-none absolute bottom-full left-0 z-10 mb-2 hidden rounded-lg border bg-popover px-3 py-2 text-sm whitespace-nowrap text-popover-foreground shadow-md group-hover:block group-focus-visible:block"
                      >
                        <span className="font-semibold">{formatFull(p.n)}</span>{" "}
                        <span className="text-muted-foreground">
                          {p.label} ({pcts[i]}%)
                        </span>
                      </span>
                    </div>
                  ) : null,
                )}
              </div>
            ) : (
              <div className="mt-4 h-7 rounded-[4px] bg-sidebar-accent" aria-hidden />
            )}
            <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
              {parts.map((p) => (
                <li key={p.key} className="flex items-center gap-1.5">
                  <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: p.color }} />
                  <span className="text-sidebar-muted">{p.label}</span>
                  <span className="font-semibold">{formatFull(p.n)}</span>
                </li>
              ))}
            </ul>
            <details className="mt-3 text-sm">
              <summary className="w-fit cursor-pointer rounded text-sidebar-muted underline-offset-4 hover:text-sidebar-foreground hover:underline focus-visible:outline-2 focus-visible:outline-white">
                Show as a table
              </summary>
              <table className="mt-2 w-full max-w-sm text-left">
                <caption className="sr-only">Leads by stage</caption>
                <thead className="text-sidebar-muted">
                  <tr>
                    <th scope="col" className="py-1 font-medium">
                      Stage
                    </th>
                    <th scope="col" className="py-1 text-right font-medium">
                      Leads
                    </th>
                  </tr>
                </thead>
                <tbody className="tabular">
                  {STAGES.map((s) => (
                    <tr key={s.key} className="border-t border-white/10">
                      <th scope="row" className="py-1 font-normal">
                        {s.label}
                      </th>
                      <td className="py-1 text-right">{formatFull(head.open[s.key])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </div>
        </div>
      </section>

      <dl className="grid grid-cols-1 divide-y rounded-xl border bg-card px-4 shadow-xs sm:grid-cols-3 sm:divide-x sm:divide-y-0 sm:px-0">
        <Figure label="Tasks due today" value={head.dueToday} />
        <Figure label="Overdue tasks" value={head.overdue} tone={head.overdue > 0 ? "bad" : undefined} />
        <Figure label="Signed this month" value={head.signedThisMonth} />
      </dl>
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: number; tone?: "bad" }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-3 sm:flex-col sm:justify-start sm:gap-1 sm:px-5 sm:py-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={tone === "bad" ? "inline-flex items-center gap-1.5 text-2xl font-semibold text-bad" : "text-2xl font-semibold"}>
        {tone === "bad" && <TriangleAlert aria-hidden className="size-5" />}
        {formatFull(value)}
      </dd>
    </div>
  );
}
