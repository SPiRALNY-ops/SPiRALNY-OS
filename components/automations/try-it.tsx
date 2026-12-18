"use client";

import { useEffect, useState, useTransition } from "react";
import { CircleSlash, Clock, FlaskConical, ListChecks, Loader2, Pencil, Search, Send, Square } from "lucide-react";
import { findLeadsAction, tryItAction } from "@/app/(os)/settings/automation-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Definition } from "@/lib/automations/definition";
import type { DryRun, DryStep } from "@/lib/automations/dry-run";
import { actionFailed } from "@/components/leads/use-lead-action";
import { cn } from "@/lib/utils";
import { AttachedFiles } from "./attached-files";
import { StepWords } from "./step-words";

type Lead = { id: string; name: string; detail: string };

const KIND: Record<DryStep["kind"], { Icon: typeof Clock; tone?: string }> = {
  send: { Icon: Send },
  wait: { Icon: Clock },
  check: { Icon: ListChecks },
  change: { Icon: Pencil },
  skip: { Icon: CircleSlash, tone: "text-muted-foreground" },
  stop: { Icon: Square },
};

/** "Now", "Today, 3:00 PM", "Thu, Dec 3, 9:00 AM" in New York time. */
function when(iso: string | null, timeZone: string, startedAt: number): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Math.abs(t - startedAt) < 60_000) return "Now";
  const f = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(t);
  if (f(new Date(t)) === f(new Date(startedAt))) return `Today, ${clock}`;
  if (f(new Date(t)) === f(new Date(startedAt + 86_400_000))) return `Tomorrow, ${clock}`;
  return `${new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(t)}, ${clock}`;
}

/**
 * A wait with the moment it ends, saying "until" once: "Wait 15 minutes, until today, 4:52 PM"; a wait
 * to a time of day takes the day in place of its clock ("Wait 3 days, until 10 AM" → "Wait 3 days, until
 * Mon, Dec 21, 10:00 AM"); a meeting's wait keeps its words, the moment after them in brackets.
 */
function waitWords(text: string, at: string): string {
  if (!at) return text;
  const moment = at.replace(/^(Today|Tomorrow|Now)\b/, (w) => w.toLowerCase());
  const clock = /^(.*\buntil) \d{1,2}(?::\d{2})? [AP]M$/.exec(text);
  if (clock) return `${clock[1]} ${moment}`;
  return /\buntil\b/.test(text) ? `${text} (${moment})` : `${text}, until ${moment}`;
}

/**
 * Try it on a lead: what the automation as it is on screen (saved or not) would do for one lead,
 * starting now, with their own details in the words. Sends nothing, changes nothing.
 */
export function TryIt({ automationKey, definition, timeZone }: { automationKey: string; definition: Definition; timeZone: string }) {
  const [q, setQ] = useState("");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [lead, setLead] = useState<Lead | null>(null);
  const [result, setResult] = useState<{ run: Extract<DryRun, { ok: true }>; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [running, startRun] = useTransition();

  // The leads this person worked on last, to pick from before anything is typed.
  const [recent, setRecent] = useState<Lead[]>([]);
  useEffect(() => {
    let live = true;
    findLeadsAction({ q: "" }).then((r) => live && r.ok && setRecent(r.leads), () => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = setTimeout(
      () =>
        startSearch(async () => {
          try {
            const r = await findLeadsAction({ q });
            setLeads(r?.ok ? r.leads : []);
          } catch (error) {
            // Never the error page for a search: the list stays as it was.
            console.error(error);
          }
        }),
      250,
    );
    return () => clearTimeout(t);
  }, [q]);

  const run = (who: Lead) =>
    startRun(async () => {
      setError(null);
      try {
        const r = await tryItAction({ key: automationKey, personId: who.id, definition });
        if (!r) return;
        if (r.ok && r.run.ok) setResult({ run: r.run, at: Date.now() });
        else {
          setResult(null);
          setError(r.ok ? (r.run.ok ? null : r.run.error) : r.error);
        }
      } catch (error) {
        actionFailed(error);
      }
    });

  return (
    <div className="flex flex-col gap-5">
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <FlaskConical aria-hidden className="mt-0.5 size-4 shrink-0" />
        Pick a lead to see what this would do for them, starting now: every step, when, and the words with their details. It sends nothing and changes nothing, and it uses
        the steps as they are on screen, saved or not.
      </p>
      {lead ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{lead.name}</span>
            <span className="block text-xs break-words text-muted-foreground">{lead.detail}</span>
          </span>
          <Button size="sm" disabled={running} onClick={() => run(lead)}>
            {running && <Loader2 aria-hidden className="size-4 animate-spin" />}
            {result ? "Try it again" : "Try it"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLead(null);
              setResult(null);
            }}
          >
            Pick someone else
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor="try-search" className="text-sm font-semibold">
            Lead
          </label>
          <div className="relative max-w-md">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input id="try-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="A name, email or phone" autoComplete="off" className="pl-9" />
          </div>
          {q.trim().length < 2 && recent.length > 0 && <p className="mt-1 text-xs font-semibold text-muted-foreground">You worked on lately</p>}
          {(q.trim().length >= 2 || recent.length > 0) && (
            <ul aria-live="polite" aria-busy={searching} className="flex max-w-md flex-col divide-y rounded-xl border bg-card">
              {q.trim().length >= 2 && leads.length === 0 ? (
                <li className="px-3 py-2 text-sm text-muted-foreground">{searching ? "Looking…" : "No lead matches that."}</li>
              ) : (
                (q.trim().length >= 2 ? leads : recent).map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setLead(l);
                        run(l);
                      }}
                      className="flex w-full flex-col px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="font-semibold">{l.name}</span>
                      <span className="text-xs break-words text-muted-foreground">{l.detail}</span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-xl border border-bad px-3 py-2 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
      {result && (
        <section aria-label={`What it would do for ${result.run.lead}`} className="flex flex-col gap-3">
          {result.run.notes.map((n) => (
            <p key={n} className="rounded-xl border px-3 py-2 text-sm">
              {n}
            </p>
          ))}
          <ol className="flex flex-col">
            {result.run.steps.map((s, i) => {
              const k = KIND[s.kind];
              // A wait's time is when it ends, so it goes in its words ("until 5:14 PM"), not the time
              // column, where it would read as if the wait happened then.
              const at = when(s.at, timeZone, result.at);
              const stamp = s.kind === "wait" ? "" : at;
              const text = s.kind === "wait" ? waitWords(s.text, at) : s.text;
              return (
                <li key={i} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 pb-4 sm:grid-cols-[9rem_1.75rem_minmax(0,1fr)]">
                  <span className="hidden pt-1 text-right text-xs font-semibold text-muted-foreground sm:block">{stamp}</span>
                  <span className="relative flex justify-center">
                    <span className="z-10 flex size-7 items-center justify-center rounded-full border bg-card">
                      <k.Icon aria-hidden className={cn("size-3.5", k.tone)} />
                    </span>
                    {i < result.run.steps.length - 1 && <span aria-hidden className="absolute top-7 bottom-[-1rem] w-px bg-border" />}
                  </span>
                  <div className="min-w-0 pt-0.5">
                    {stamp && <p className="text-xs font-semibold text-muted-foreground sm:hidden">{stamp}</p>}
                    <p className={cn("text-sm font-semibold break-words", k.tone)}>
                      <StepWords text={text} />
                    </p>
                    {s.preview && (
                      <div className="mt-2 rounded-xl border bg-muted/50 p-3 text-sm">
                        {s.preview.subject && <p className="mb-2 font-semibold break-words">{s.preview.subject}</p>}
                        <p className="break-words whitespace-pre-wrap">{withLinks(s.preview.body)}</p>
                        {s.preview.files && <AttachedFiles files={s.preview.files} className="mt-3" />}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {result.run.exits.length > 0 && (
            <p className="text-sm text-muted-foreground">
              It stops early if {result.run.exits.map((x) => x.charAt(0).toLowerCase() + x.slice(1)).join(", ").replace(/, ([^,]*)$/, " or $1")}.
            </p>
          )}
          {result.run.goal && <p className="text-sm text-muted-foreground">{result.run.goal}</p>}
        </section>
      )}
    </div>
  );
}

/**
 * [Words](link) as the email shows it: the words, underlined (the address on hover). A link this copy
 * of Spiral OS can't make yet ("[their Welcome form link]") says so after the words.
 */
const LINK = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|\[[^\]\n]{1,80}\])\)/g;
function withLinks(body: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(LINK)) {
    out.push(body.slice(last, m.index));
    const blank = m[2].startsWith("[");
    out.push(
      <span key={m.index} title={blank ? undefined : m[2]} className="font-semibold underline underline-offset-4">
        {m[1]}
      </span>,
    );
    if (blank) out.push(<span key={`${m.index}b`} className="text-muted-foreground"> ({m[2].slice(1, -1)})</span>);
    last = m.index + m[0].length;
  }
  out.push(body.slice(last));
  return out;
}
