"use client";

import { useState } from "react";
import Link from "next/link";
import { CircleCheck, CircleDashed } from "lucide-react";
import { toast } from "sonner";
import { setLastMarketingAction, tickCutoverAction } from "@/app/(os)/settings/cutover-actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { InfoTip } from "@/components/analytics/info-tip";
import { Button } from "@/components/ui/button";
import type { SideBySide, Stage } from "@/lib/cutover/status";
import { cn } from "@/lib/utils";
import { Panel } from "./section";

/**
 * Switching over from HighLevel: how far along it is (the band), each stage's steps in order with
 * what Spiral OS sees or who ticked them, and the week side by side.
 */
export function CutoverChecklist({ stages, sideBySide: sbs, canTick, lastMarketing }: { stages: Stage[]; sideBySide: SideBySide; canTick: boolean; lastMarketing: string | null }) {
  const all = stages.flatMap((s) => s.items);
  const done = all.filter((i) => i.done).length;
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="How far along" className="hero-band rounded-2xl bg-[#252526] p-5 text-sidebar-foreground shadow-sm ring-1 ring-white/5 sm:p-7 dark:bg-[#323234] dark:ring-white/15">
        <p className="text-sm font-semibold">How far along</p>
        <p className="mt-1 text-5xl font-bold tracking-tight">
          {done} <span className="text-2xl font-semibold">of {all.length} steps done</span>
        </p>
        {/* One equal segment per step, the done ones filled from the left in light ink (orange is never a
            fill): about 9:1 against the empty ones on the band, in both themes. */}
        <div className="mt-5 flex h-4 w-full gap-0.5 overflow-hidden rounded-md" aria-hidden>
          {all.map((i, n) => (
            <span key={i.id} className={cn("h-full flex-1", n < done ? "bg-white/90" : "bg-white/10")} />
          ))}
        </div>
        {/* The stages in order: down the first column, then the second (one row on a wide screen). */}
        <ol className="mt-3 grid gap-x-8 gap-y-1 text-sm sm:grid-flow-col sm:grid-rows-2 2xl:grid-rows-1">
          {stages.map((s, si) => (
            <li key={s.title}>
              <span className="font-semibold">
                {si + 1}. {s.title}
              </span>
              : {s.items.filter((i) => i.done).length} of {s.items.length}
            </li>
          ))}
        </ol>
      </section>

      {/* Ordered stages: on a wide screen two side by side, read across (1 2, then 3 4), each pair's top aligned. */}
      <div className="grid items-start gap-6 2xl:grid-cols-2">
        {stages.map((s, si) => (
          <Panel key={s.title} id={`stage-${si}`} title={`${si + 1}. ${s.title}`} description={s.intro}>
            <ol className="flex flex-col divide-y">
              {s.items.map((i) => (
                <li key={i.id} className="flex items-start gap-3 px-5 py-3.5">
                  {i.done ? <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-good" /> : <CircleDashed aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold break-words">
                      <span className="sr-only">{i.done ? "Done: " : "Not yet: "}</span>
                      {i.title}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-snug break-words text-muted-foreground">
                      {i.detail}
                      {i.tech && <InfoTip label={`How: ${i.title}`}>{i.tech}</InfoTip>}
                    </p>
                    {i.note && <p className="mt-1 text-[13px] leading-snug break-words">{i.note}</p>}
                    {i.id === "marketing_wait" && <LastMarketing value={lastMarketing} canEdit={canTick} />}
                  </div>
                  {/* Steps outside Spiral OS are ticked by hand; the rest Spiral OS sees for itself (said once, above). */}
                  {i.how === "manual" ? <Tick id={i.id} title={i.title} done={i.done} canTick={canTick} /> : <span className="sr-only">(Spiral OS checks this itself.)</span>}
                </li>
              ))}
            </ol>
          </Panel>
        ))}
      </div>

      <Panel
        id="sbs"
        title="The last 7 days, side by side"
        description={
          sbs.rows.length
            ? `HighLevel's workflows sent ${sbs.highLevelTotal} ${sbs.highLevelTotal === 1 ? "message" : "messages"}; Spiral OS's automations in Test would have sent ${sbs.spiralTotal}. Each lead below shows both, so differences stand out.`
            : "Nothing yet: once automations are in Test and HighLevel's changes come across, each lead's messages show here, both ways."
        }
      >
        {sbs.rows.length > 0 && (
          <ul className="flex flex-col divide-y">
            <li aria-hidden className="hidden grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)] gap-6 px-5 py-2 text-xs font-semibold text-muted-foreground md:grid">
              <span>Lead</span>
              <span>HighLevel sent</span>
              <span>Spiral OS would have sent</span>
            </li>
            {sbs.rows.map((r) => (
              <li key={r.personId} className="grid gap-2 px-5 py-3 text-sm md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)] md:gap-6">
                <Link href={`/leads/${r.personId}`} className="font-semibold break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                  {r.name}
                </Link>
                <Column label="HighLevel sent" items={r.highLevel} />
                <Column label="Spiral OS would have sent" items={r.spiral.map((x) => x.replace(/^Would (email|text|alert the team:?) /i, (_, w: string) => (w.startsWith("alert") ? "Team alert: " : `${w.charAt(0).toUpperCase()}${w.slice(1)}: `)))} />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function Column({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold text-muted-foreground md:sr-only">{label}</p>
      {items.length ? (
        <ul className="flex flex-col gap-0.5">
          {items.map((t, i) => (
            <li key={i} className="break-words">
              {t}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">Nothing</p>
      )}
    </div>
  );
}

function Tick({ id, title, done, canTick }: { id: string; title: string; done: boolean; canTick: boolean }) {
  const { pending, run } = useLeadAction();
  return (
    <label className={cn("inline-flex min-h-6 shrink-0 items-center gap-2 text-sm font-semibold", !canTick && "text-muted-foreground")}>
      <input
        type="checkbox"
        checked={done}
        disabled={!canTick || pending}
        aria-label={`${title}: done`}
        onChange={(e) => run(() => tickCutoverAction({ id, done: e.target.checked }), { onOk: () => toast.success(e.target.checked ? "Ticked" : "Unticked") })}
        className="size-5 accent-[var(--primary)]"
      />
      Done
    </label>
  );
}

function LastMarketing({ value, canEdit }: { value: string | null; canEdit: boolean }) {
  const [date, setDate] = useState(value ? value.slice(0, 10) : "");
  const { pending, run } = useLeadAction();
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2">
      <div className="flex flex-col gap-1">
        <label htmlFor="last-marketing" className="text-xs font-semibold">
          HighLevel&apos;s last marketing email went out on
        </label>
        <input id="last-marketing" type="date" value={date} disabled={!canEdit} onChange={(e) => setDate(e.target.value)} className="h-9 rounded-md border border-input bg-card px-2 text-sm" />
      </div>
      {canEdit && (
        <Button size="sm" variant="outline" disabled={pending || date === (value?.slice(0, 10) ?? "")} onClick={() => run(() => setLastMarketingAction({ date: date || null }), { onOk: () => toast.success("Saved") })}>
          Save
        </Button>
      )}
    </div>
  );
}
