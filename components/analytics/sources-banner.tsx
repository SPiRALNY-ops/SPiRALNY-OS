import { CircleCheck, Clock } from "lucide-react";
import { shortDate, todayIn } from "@/lib/analytics/range";
import type { SourceStatus } from "@/lib/analytics/types";
import { listOf } from "@/lib/format";
import { clockLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { SampleBadge } from "./chart-parts";
import { InfoTip } from "./info-tip";

/**
 * When a sync finished, in words that stay true for the whole day the page is cached for (the
 * render is keyed by New York's day): "today at 6:04 AM", "yesterday at 6:04 AM", else "Nov 28".
 */
function when(iso: string, today: string, timeZone: string): string {
  const at = new Date(iso);
  const day = todayIn(timeZone, at);
  if (day === today) return `today at ${clockLabel(at, timeZone)}`;
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === yesterday.toISOString().slice(0, 10)) return `yesterday at ${clockLabel(at, timeZone)}`;
  return shortDate(day);
}

/** "Search Console last updated Nov 25", or "Search Console Nov 25, Instantly Nov 26" when the days differ. */
function behindLine(stale: SourceStatus[], timeZone: string): string {
  const day = (s: SourceStatus) => shortDate(todayIn(timeZone, new Date(s.lastSuccessAt!)));
  const days = new Set(stale.map(day));
  if (days.size === 1) return `${listOf(stale.map((s) => s.label))} last updated ${day(stale[0])}.`;
  return `Last updated: ${stale.map((s) => `${s.label} ${day(s)}`).join(", ")}.`;
}

/**
 * Says plainly which numbers are real and which are samples. With everything
 * waiting it explains at length; once sources are live it shrinks to one line,
 * and says when the data was last updated if a source hasn't synced for a while.
 */
export function SourcesBanner({ sources, today, timeZone }: { sources: SourceStatus[]; today: string; timeZone: string }) {
  const live = sources.filter((s) => s.origin === "real");
  const latest = live.map((s) => s.lastSuccessAt).filter((d): d is string => Boolean(d)).sort().at(-1);

  if (live.length === 0) {
    return (
      <section aria-label="Data sources" className="rounded-xl border border-l-4 border-l-brand bg-card p-4 shadow-xs sm:p-5">
        <p className="font-bold">These are sample numbers for now</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Each section marked <SampleBadge className="mx-0.5 align-[1px]" /> switches to Spiral NY&apos;s real numbers as soon as its
          source is connected.
        </p>
        <ul className="mt-4 grid gap-x-2 gap-y-2.5 sm:grid-cols-2 sm:gap-y-2 lg:grid-cols-3 xl:grid-cols-5">
          {sources.map((s) => (
            <li key={s.key} className="flex items-start gap-2.5 sm:rounded-lg sm:bg-muted/70 sm:px-3 sm:py-2.5">
              <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 text-sm">
                <p className="font-semibold max-sm:inline">{s.label}</p>
                <span className="text-muted-foreground sm:hidden">: </span>
                <p className="text-muted-foreground max-sm:inline">Waiting for {s.waitingFor}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const allLive = live.length === sources.length;
  const stale = live.filter((s) => s.stale);
  const allStale = stale.length === live.length;
  const syncDays = [...new Set(live.map((s) => todayIn(timeZone, new Date(s.lastSuccessAt!))))].sort();
  const count = allLive ? `all ${sources.length} sources` : `${live.length} of ${sources.length} sources`;
  return (
    <section aria-label="Data sources" className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border bg-card px-4 py-3 shadow-xs">
      <p className="flex items-start gap-2 text-sm">
        {allLive && !stale.length && <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-good md:hidden" />}
        <span>
          {allStale ? (
            // Every source is behind: say when the numbers are from, not that they're live.
            <>
              <span className="font-semibold">Data from {count}</span>
              <span className="text-muted-foreground">
                , last updated {syncDays.length > 1 ? `between ${shortDate(syncDays[0])} and ${shortDate(syncDays.at(-1)!)}` : latest && when(latest, today, timeZone)}
              </span>
            </>
          ) : (
            <>
              <span className="font-semibold">Live data from {count}</span>
              {latest && <span className="text-muted-foreground">, updated {when(latest, today, timeZone)}</span>}
              {stale.length > 0 && <span className="text-muted-foreground">. {behindLine(stale, timeZone)}</span>}
            </>
          )}
        </span>
      </p>
      {/* With everything live the chips only repeat the sentence, so phones skip them. */}
      <ul className={cn("flex-wrap gap-1.5", allLive ? "hidden md:flex" : "flex")}>
        {sources.map((s) => {
          const real = s.origin === "real";
          return (
            <li
              key={s.key}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs",
                real ? "bg-card" : "border-dashed border-brand/60 bg-brand-soft",
              )}
            >
              {real && !s.stale ? (
                <CircleCheck aria-hidden className="size-3.5 text-good" />
              ) : (
                <Clock aria-hidden className="size-3.5 text-muted-foreground" />
              )}
              <span className="font-medium">{s.label}</span>
              {/* A behind source says when it last synced, unless the sentence already gave the one day for all. */}
              {real && s.stale && s.lastSuccessAt && !(allStale && syncDays.length === 1) ? (
                <span className="text-muted-foreground">{shortDate(todayIn(timeZone, new Date(s.lastSuccessAt)))}</span>
              ) : real ? (
                <span className="sr-only">{s.stale ? ": behind" : ": live"}</span>
              ) : (
                <>
                  <span className="text-muted-foreground">sample</span>
                  <InfoTip label={`${s.label} status`}>
                    Waiting for {s.waitingFor}. Sections from this source show labelled sample numbers until then.
                  </InfoTip>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
