"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert, Copy, Info, Loader2, MoreHorizontal, Plus, Send, Tag, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  countAudienceAction,
  deleteNewsletterAction,
  duplicateNewsletterAction,
  saveNewsletterAction,
  scheduleNewsletterAction,
  sendNewsletterTestAction,
  stopNewsletterAction,
  unscheduleNewsletterAction,
} from "@/app/(os)/settings/newsletter-actions";
import { InfoTip } from "@/components/analytics/info-tip";
import { EmailPreview } from "@/components/automations/email-preview";
import { STAGE_MARKS } from "@/components/leads/stage-series";
import { actionFailed } from "@/components/leads/use-lead-action";
import { LeaveDialog, useUnsavedChanges } from "@/components/shell/unsaved-changes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { TokenEditor, type TokenField } from "@/components/ui/token-editor";
import { emailPreviewHtml } from "@/lib/automations/preview";
import { displayName } from "@/lib/leads/format";
import { STAGES, type Stage } from "@/lib/leads/types";
import { NO_POSTAL_ADDRESS } from "@/lib/messaging/settings";
import {
  audienceProblems,
  maxAudience,
  NAME_MAX,
  NEWSLETTER_FIELDS,
  paceLabel,
  PER_MINUTE,
  perDay,
  skipReason,
  STATUS_LABELS,
  wordsProblems,
  type Audience,
  type Draft,
} from "@/lib/newsletters/rules";
import type { AudienceCount, NewsletterRow, RecipientView } from "@/lib/newsletters/store";
import type { Described } from "@/lib/newsletters/words";
import { cn } from "@/lib/utils";
import { Progress, SendingLink, SETTLED_IN_SENDING, SubjectWords } from "./newsletter-bits";
import { fieldLabel, hint, Panel } from "./section";

type TagChoice = { id: string; name: string; count: number };

const FIELDS: TokenField[] = NEWSLETTER_FIELDS.map((f) => ({ key: f.key, label: f.label, fallback: f.key === "email" ? undefined : f.key === "first_name" ? "there" : "" }));
const n = (x: number) => x.toLocaleString("en-US");
const peopleWord = (x: number) => `${n(x)} ${x === 1 ? "person" : "people"}`;
const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);
const draftOf = (r: NewsletterRow): Draft => ({ name: r.name, subject: r.subject, body: r.body, audience: r.audience });

/**
 * One newsletter. While it's a draft: its name, subject and words (fields and links as chips), who
 * gets it (stages and tags, with a live count of who that is now), and beside it the email as people
 * get it; a test to yourself; Schedule (Marcel or OpsLabs: now or later). Once it starts: how far
 * it has got, how it went, and who it reached.
 */
export function NewsletterEditor(props: {
  newsletter: NewsletterRow;
  described: Described;
  count: AudienceCount;
  tags: TagChoice[];
  canSend: boolean;
  waiting: string | null;
  companyAddress: string;
  hasPostal: boolean;
  dailyCap: number;
  mailFrom: string;
  people: RecipientView[];
  today: string;
  later: { day: string; time: string };
}) {
  const { newsletter: nl, canSend, waiting } = props;
  const router = useRouter();
  const editable = nl.status === "draft";
  const [saved, setSaved] = useState<Draft>(() => draftOf(nl));
  const [doc, setDoc] = useState<Draft>(() => draftOf(nl));
  const [base, setBase] = useState(nl.updatedAt);
  // Another tab or teammate saved it (the page re-rendered with a newer version): when nothing here
  // is unsaved, take theirs.
  const [seen, setSeen] = useState(nl.updatedAt);
  if (nl.updatedAt !== seen) {
    setSeen(nl.updatedAt);
    if (same(doc, saved)) {
      setSaved(draftOf(nl));
      setDoc(draftOf(nl));
      setBase(nl.updatedAt);
    }
  }
  const dirty = editable && !same(doc, saved);
  const [busy, start] = useTransition();
  const { leaving, leaveNow, stay } = useUnsavedChanges(dirty);
  const count = useAudienceCount(doc.audience, props.count);
  const max = maxAudience(props.dailyCap);

  const problems = useMemo(() => {
    const out = [...wordsProblems(doc), ...audienceProblems(doc.audience)];
    if (!props.hasPostal) out.push(NO_POSTAL_ADDRESS);
    if (doc.audience.stages.length && !count.loading && count.value.people === 0) out.push("Nobody matches “Who gets it” yet: choose more stages or fewer tags.");
    if (count.value.people > max) out.push(`That's more than the ${n(max)} people it can reach within 3 days. Narrow “Who gets it”.`);
    return out;
  }, [doc, props.hasPostal, count, max]);

  const set = (patch: Partial<Draft>) => setDoc((d) => ({ ...d, ...patch }));
  const setAudience = (patch: Partial<Audience>) => setDoc((d) => ({ ...d, audience: { ...d.audience, ...patch } }));

  /** Saves, then (if given) carries on; resolves false when it didn't save. */
  const saveNow = async (): Promise<string | null> => {
    const r = await saveNewsletterAction({ id: nl.id, base, draft: doc });
    if (!r) return null;
    if (!r.ok) {
      toast.error(r.error);
      return null;
    }
    setSaved(doc);
    setBase(r.updatedAt);
    setSeen(r.updatedAt);
    return r.updatedAt;
  };
  const act = (fn: () => Promise<void>) =>
    start(async () => {
      try {
        await fn();
      } catch (error) {
        actionFailed(error);
      }
    });
  const save = () =>
    act(async () => {
      if (await saveNow()) {
        toast.success("Draft saved");
        router.refresh();
      }
    });

  const [scheduling, setScheduling] = useState(false);
  const [confirm, setConfirm] = useState<null | "stop" | "delete">(null);
  const openSchedule = () => {
    if (problems.length) return void toast.error(problems[0]);
    if (!dirty) return setScheduling(true);
    act(async () => {
      if (await saveNow()) setScheduling(true);
    });
  };
  const test = () => {
    const p = wordsProblems({ ...doc, name: doc.name || "test" })[0];
    if (p) return void toast.error(p);
    act(async () => {
      const r = await sendNewsletterTestAction({ subject: doc.subject, body: doc.body });
      if (!r) return;
      if (!r.ok) return void toast.error(r.error);
      if (r.status === "sent" || r.status === "delivered") toast.success(`Test sent to ${r.to}`, { description: "Fields are filled in with your own name." });
      else toast(r.status === "held" ? "Test kept, not sent" : r.status === "queued" ? "Test waiting to go" : "Test not sent", { description: r.note ?? undefined });
    });
  };
  const duplicate = () =>
    act(async () => {
      const r = await duplicateNewsletterAction({ id: nl.id });
      if (!r) return;
      if (!r.ok) return void toast.error(r.error);
      toast.success("Copied as a new draft");
      router.push(`/settings/newsletters/${r.id}`);
    });
  const unschedule = () =>
    act(async () => {
      const r = await unscheduleNewsletterAction({ id: nl.id });
      if (!r) return;
      if (!r.ok) return void toast.error(r.error);
      toast.success("Back to a draft", { description: "Change it, then schedule it again." });
      router.refresh();
    });
  const stop = () =>
    act(async () => {
      const r = await stopNewsletterAction({ id: nl.id });
      if (!r) return;
      setConfirm(null);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Stopped", { description: r.sent ? `${peopleWord(r.sent)} already had it; nobody else will get it.` : "Nobody got it." });
      router.refresh();
    });
  const remove = () =>
    act(async () => {
      const r = await deleteNewsletterAction({ id: nl.id });
      if (!r) return;
      if (!r.ok) {
        setConfirm(null);
        return void toast.error(r.error);
      }
      toast.success(`Deleted “${nl.name}”`);
      router.push("/settings/newsletters");
    });

  const started = Boolean(nl.startedAt);
  const deletable = !started && (nl.status === "draft" || nl.status === "stopped" || nl.status === "missed");
  const title = (editable ? doc.name : nl.name).trim() || "Untitled newsletter";

  return (
    <div className="flex flex-col gap-6">
      <LeaveDialog
        leaving={leaving}
        busy={busy}
        description="Your changes to this newsletter aren't saved. Save them to keep them, or leave them behind."
        onSaveAndLeave={(go) =>
          act(async () => {
            if (await saveNow()) leaveNow(go);
          })
        }
        onDiscardAndLeave={(go) => {
          setDoc(saved); // nothing unsaved now, so nothing asks again
          leaveNow(go);
        }}
        onStay={stay}
      />

      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="brand-underline text-2xl leading-tight font-bold tracking-tight break-words">{title}</h1>
          <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="rounded-full border px-2 py-0.5 text-xs font-semibold">{STATUS_LABELS[nl.status]}</span>
            <span className="text-muted-foreground">{headerLine(props.described, nl)}</span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {editable && (
            <Button variant="outline" disabled={busy} onClick={test}>
              <Send aria-hidden className="size-4" />
              Send a test to me
            </Button>
          )}
          {editable && canSend && (
            <Button disabled={busy} onClick={openSchedule}>
              {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
              Schedule…
            </Button>
          )}
          {nl.status === "scheduled" && canSend && (
            <Button variant="outline" disabled={busy} onClick={unschedule}>
              Unschedule
            </Button>
          )}
          {nl.status === "sending" && canSend && (
            <Button variant="outline" disabled={busy} onClick={() => setConfirm("stop")}>
              Stop sending
            </Button>
          )}
          {!editable && nl.status !== "scheduled" && nl.status !== "sending" && (
            <Button variant="outline" disabled={busy} onClick={duplicate}>
              <Copy aria-hidden className="size-4" />
              Duplicate
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label="More for this newsletter" disabled={busy}>
                <MoreHorizontal aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={duplicate}>
                <Copy aria-hidden className="size-4" />
                Duplicate as a new draft
              </DropdownMenuItem>
              {nl.status === "scheduled" && canSend && (
                <DropdownMenuItem onSelect={() => setConfirm("stop")}>
                  <X aria-hidden className="size-4" />
                  Cancel it
                </DropdownMenuItem>
              )}
              {deletable && (
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirm("delete")}>
                  <Trash2 aria-hidden className="size-4" />
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {editable && !canSend && <Notice>Anyone on the team can write and test a newsletter; Marcel or OpsLabs sends it.</Notice>}
      {waiting && (editable || nl.status === "scheduled" || nl.status === "sending") && (
        <Notice>
          {nl.status === "sending" ? "It's paused for now: " : nl.status === "scheduled" ? "It will wait: " : "Newsletters wait for now: "}
          {waiting.charAt(0).toLowerCase() + waiting.slice(1)}
          {nl.status === "scheduled" && " If it can't start within a day of its time, it isn't sent."}
          {SETTLED_IN_SENDING.test(waiting) && <SendingLink />}
        </Notice>
      )}
      {nl.note && <Notice>{nl.note}</Notice>}
      {editable && !dirty && problems.length > 0 && (
        <p className="-mt-2 flex items-start gap-2 text-sm text-muted-foreground">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>Before it can go: {problems[0]}</span>
        </p>
      )}

      {started && <Results nl={nl} described={props.described} />}

      <div className="grid items-start gap-6 lg:grid-cols-2 2xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] 3xl:grid-cols-[minmax(0,60rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          {editable ? (
            <WordsPanel doc={doc} set={set} />
          ) : (
            <Panel id="nl-words" title="The email">
              <dl className="flex flex-col gap-1 px-5 py-4 text-sm">
                <dt className="font-semibold">Subject</dt>
                <dd className="break-words">
                  <SubjectWords subject={nl.subject} />
                </dd>
              </dl>
            </Panel>
          )}
          <AudiencePanel
            audience={editable ? doc.audience : nl.audience}
            setAudience={editable ? setAudience : null}
            count={count}
            tags={props.tags}
            dailyCap={props.dailyCap}
            started={started}
            total={nl.stats.total}
          />
        </div>
        <PreviewPanel subject={editable ? doc.subject : nl.subject} body={editable ? doc.body : nl.body} companyAddress={props.companyAddress} mailFrom={props.mailFrom} />
      </div>

      {started && <PeoplePanel people={props.people} total={nl.stats.total} />}

      {dirty && (
        <div role="region" aria-label="Changes" data-change-bar className="sticky bottom-3 z-10 flex flex-col gap-2 rounded-2xl border bg-card p-3 shadow-lg sm:flex-row sm:items-center sm:justify-between sm:p-4">
          <p className="flex items-start gap-2 text-sm">
            {problems[0] ? (
              <>
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span>
                  <span className="font-semibold">Not saved yet.</span> Before it can go: {problems[0]}
                </span>
              </>
            ) : (
              <span className="font-semibold">You have changes that aren&apos;t saved.</span>
            )}
          </p>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setDoc(saved)}>
              Undo changes
            </Button>
            <Button disabled={busy || !doc.name.trim()} onClick={save}>
              {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
              Save draft
            </Button>
          </div>
        </div>
      )}

      {scheduling && (
        <ScheduleDialog
          name={title}
          people={count.value.people}
          dailyCap={props.dailyCap}
          waiting={waiting}
          today={props.today}
          later={props.later}
          mailFrom={props.mailFrom}
          onClose={() => setScheduling(false)}
          onSchedule={(when) =>
            act(async () => {
              const r = await scheduleNewsletterAction({ id: nl.id, base, when });
              if (!r) return;
              if (!r.ok) return void toast.error(r.error);
              setScheduling(false);
              toast.success(when.kind === "now" ? (waiting ? "Scheduled: it goes once email is On" : "Going out now") : "Scheduled", {
                description: when.kind === "now" ? `To ${peopleWord(count.value.people)}, about ${PER_MINUTE} a minute.` : undefined,
              });
              router.refresh();
            })
          }
          busy={busy}
        />
      )}

      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          {confirm === "delete" ? (
            <>
              <DialogHeader>
                <DialogTitle>Delete “{title}”?</DialogTitle>
                <DialogDescription>Nobody has received it. Deleting it can&apos;t be undone.</DialogDescription>
              </DialogHeader>
              <DialogFooter className="gap-2 sm:justify-start">
                <Button variant="destructive" disabled={busy} onClick={remove}>
                  {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
                  Delete it
                </Button>
                <Button variant="outline" onClick={() => setConfirm(null)}>
                  Keep it
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{nl.status === "scheduled" ? `Cancel “${title}”?` : `Stop “${title}”?`}</DialogTitle>
                <DialogDescription>
                  {nl.status === "scheduled"
                    ? "It won't go out. To change it and send it later, use Unschedule instead."
                    : `${nl.stats.sent ? `${peopleWord(nl.stats.sent)} already have it. ` : ""}Nobody else will get it, and it can't be started again (you can duplicate it).`}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="gap-2 sm:justify-start">
                <Button disabled={busy} onClick={stop}>
                  {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
                  {nl.status === "scheduled" ? "Cancel it" : "Stop sending"}
                </Button>
                <Button variant="outline" onClick={() => setConfirm(null)}>
                  {nl.status === "scheduled" ? "Keep it scheduled" : "Keep sending"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function headerLine(d: Described, nl: NewsletterRow): string {
  switch (nl.status) {
    case "draft":
      return d.result ?? "";
    case "scheduled":
      return `${d.when} (New York time)${nl.scheduledBy ? `, scheduled by ${nl.scheduledBy.split(/\s+/)[0]}` : ""}.`;
    default:
      return `${d.when}. ${d.result ?? ""}`.trim();
  }
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl border bg-card px-4 py-3 text-sm">
      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span>{children}</span>
    </p>
  );
}

// ---- The words ----------------------------------------------------------------------------------

function WordsPanel({ doc, set }: { doc: Draft; set: (p: Partial<Draft>) => void }) {
  return (
    <Panel id="nl-words" title="The email">
      <div className="flex flex-col gap-5 px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="nl-name" className={fieldLabel}>
            Name
          </label>
          <Input id="nl-name" value={doc.name} maxLength={NAME_MAX} onChange={(e) => set({ name: e.target.value })} aria-describedby="nl-name-hint" />
          <p id="nl-name-hint" className={hint}>
            Only the team sees it.
          </p>
        </div>
        <TokenEditor
          id="nl-subject"
          label="Subject"
          labelClassName={fieldLabel}
          value={doc.subject}
          onChange={(subject) => set({ subject })}
          fields={FIELDS}
          multiline={false}
          placeholder="What's new at SPiRALNY"
        />
        <div className="flex flex-col gap-1.5">
          <TokenEditor
            id="nl-body"
            label="The words"
            labelClassName={fieldLabel}
            value={doc.body}
            onChange={(body) => set({ body })}
            fields={FIELDS}
            links
            rows={14}
            placeholder="Write your news here…"
            describedBy="nl-body-hint"
          />
          <p id="nl-body-hint" className={hint}>
            A blank line starts a new paragraph. A link alone on its line becomes a button. Spiral NY&apos;s address and an unsubscribe link
            go at the bottom on their own.
          </p>
        </div>
      </div>
    </Panel>
  );
}

// ---- Who gets it --------------------------------------------------------------------------------

type Counted = { value: AudienceCount; loading: boolean };

/** Who "Who gets it" reaches now, asked again once the choices stop changing. */
function useAudienceCount(audience: Audience, initial: AudienceCount): Counted {
  const key = JSON.stringify(audience);
  const [state, setState] = useState<{ key: string; value: AudienceCount }>({ key, value: initial });
  const latest = useRef(key);
  useEffect(() => {
    latest.current = key;
    if (key === state.key) return;
    const t = setTimeout(async () => {
      try {
        const r = await countAudienceAction(JSON.parse(key));
        if (r?.ok && latest.current === key) setState({ key, value: r.count });
      } catch (error) {
        actionFailed(error);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [key, state.key]);
  return { value: state.value, loading: state.key !== key };
}

function AudiencePanel({
  audience,
  setAudience,
  count,
  tags,
  dailyCap,
  started,
  total,
}: {
  audience: Audience;
  setAudience: ((p: Partial<Audience>) => void) | null;
  count: Counted;
  tags: TagChoice[];
  dailyCap: number;
  started: boolean;
  total: number;
}) {
  const c = count.value;
  const chosenTags = audience.tags.map((id) => tags.find((t) => t.id === id) ?? { id, name: "A deleted tag", count: 0 });
  const readOnly = !setAudience;
  const toggleStage = (s: Stage, on: boolean) =>
    setAudience?.({ stages: STAGES.map((x) => x.key).filter((k) => (k === s ? on : audience.stages.includes(k))) });
  const leftOut = [
    c.noEmail ? `${n(c.noEmail)} with no email` : null,
    c.optedOut ? `${n(c.optedOut)} who opted out of email` : null,
  ].filter(Boolean);
  return (
    <Panel
      id="nl-who"
      title={
        <span className="inline-flex items-center gap-1">
          Who gets it
          <InfoTip label="who gets it">
            People on the Leads board in the stages you choose (and, if you pick tags, with any of them), who have an email and haven&apos;t opted out.
            Someone whose email two records share gets it once. HighLevel&apos;s cold contacts never get it: only people already in Leads.
          </InfoTip>
        </span>
      }
    >
      <fieldset className="px-5 py-4" disabled={readOnly}>
        <legend className={cn(fieldLabel, "mb-2")}>Stages</legend>
        <ul className="grid gap-x-6 sm:grid-cols-2">
          {STAGES.map((s) => {
            const on = audience.stages.includes(s.key);
            return (
              <li key={s.key}>
                <label className={cn("flex min-h-9 items-center gap-2.5 rounded-md text-sm", !readOnly && "cursor-pointer")}>
                  <input type="checkbox" checked={on} onChange={(e) => toggleStage(s.key, e.target.checked)} className="size-4 accent-[var(--primary)]" />
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={STAGE_MARKS[s.key]} />
                  <span className="min-w-0 flex-1">{s.label}</span>
                  <span className="text-[13px] text-muted-foreground tabular">{n(c.byStage[s.key] ?? 0)}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {audience.stages.includes("not_interested") && !readOnly && (
          <p className={cn(hint, "mt-2")}>Most people in Not interested asked for nothing more or went quiet long ago. Include them only for news they&apos;d want.</p>
        )}
      </fieldset>
      <div className="flex flex-col gap-2 px-5 py-4">
        <p className={fieldLabel} id="nl-tags-label">
          Only people with any of these tags
        </p>
        <div className="flex flex-wrap items-center gap-2" aria-labelledby="nl-tags-label" role="group">
          {chosenTags.length === 0 && readOnly && <span className="text-sm text-muted-foreground">Any tag, or none.</span>}
          {chosenTags.map((t) => (
            <span key={t.id} className="inline-flex min-h-7 items-center gap-1 rounded-full border bg-background py-0.5 pr-1 pl-2.5 text-sm">
              <Tag aria-hidden className="size-3.5 text-muted-foreground" />
              {t.name}
              {!readOnly && (
                <button
                  type="button"
                  aria-label={`Take off ${t.name}`}
                  onClick={() => setAudience?.({ tags: audience.tags.filter((x) => x !== t.id) })}
                  className="grid size-6 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              )}
            </span>
          ))}
          {!readOnly && <TagAdder tags={tags} chosen={audience.tags} onAdd={(id) => setAudience?.({ tags: [...audience.tags, id] })} />}
        </div>
        {!readOnly && chosenTags.length === 0 && <p className={hint}>No tags chosen: everyone in those stages.</p>}
      </div>
      <div className="px-5 py-4" aria-live="polite">
        {started ? (
          <p className="text-sm">
            <span className="font-semibold">It was for {peopleWord(total)}</span>
            <span className="text-muted-foreground">, taken from these choices when it started.</span>
          </p>
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm">
              <span className="text-base font-bold">{audience.stages.length ? `${peopleWord(c.people)} would get it` : "Choose at least one stage"}</span>
              {count.loading && <Loader2 aria-label="Counting" className="size-4 animate-spin text-muted-foreground" />}
            </p>
            {audience.stages.length > 0 && (
              <p className={cn(hint, "mt-1")}>
                {leftOut.length ? `Left out: ${leftOut.join(" and ")}. ` : ""}
                {c.shared ? `${n(c.shared)} ${c.shared === 1 ? "record shares" : "records share"} an email with another and get${c.shared === 1 ? "s" : ""} it once. ` : ""}
                {c.people ? `It takes ${paceLabel(c.people, perDay(dailyCap))} to go out (at most ${PER_MINUTE} a minute).` : ""}
              </p>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

function TagAdder({ tags, chosen, onAdd }: { tags: TagChoice[]; chosen: string[]; onAdd: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = tags.filter((t) => !chosen.includes(t.id) && t.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <Plus aria-hidden className="size-3.5" />
          Add a tag
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <label htmlFor="nl-tag-find" className="sr-only">
          Find a tag
        </label>
        <Input id="nl-tag-find" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type to find a tag" className="h-9" />
        <ul className="mt-1 flex max-h-64 flex-col overflow-y-auto">
          {list.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">{tags.length ? "No tag matches." : "No tags yet."}</li>}
          {list.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => {
                  onAdd(t.id);
                  setOpen(false);
                  setQ("");
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="min-w-0 break-words">{t.name}</span>
                <span className="text-xs text-muted-foreground tabular">{n(t.count)}</span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

// ---- The preview --------------------------------------------------------------------------------

/** The email as people get it; it catches up once typing pauses, so typing never waits on it. */
function PreviewPanel({ subject, body, companyAddress, mailFrom }: { subject: string; body: string; companyAddress: string; mailFrom: string }) {
  const [shown, setShown] = useState({ subject, body });
  useEffect(() => {
    const t = setTimeout(() => setShown({ subject, body }), 350);
    return () => clearTimeout(t);
  }, [subject, body]);
  const html = useMemo(() => emailPreviewHtml(shown.body.trim() ? shown.body : "Your words show here as you write them.", [], companyAddress), [shown.body, companyAddress]);
  return (
    <section aria-labelledby="nl-preview" className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-6 lg:self-start">
      <h2 id="nl-preview" className="flex items-center gap-1 font-bold">
        Preview
        <InfoTip label="the preview">
          Fields show as labelled blanks; each person&apos;s own details fill them. Send yourself a test to see it filled in with your name.
        </InfoTip>
      </h2>
      <div className="min-w-0 rounded-2xl border bg-card">
        <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 border-b px-4 py-3 text-sm">
          <dt className="text-muted-foreground">From</dt>
          <dd className="truncate">Spiral NY &lt;{mailFrom}&gt;</dd>
          <dt className="text-muted-foreground">Subject</dt>
          <dd className="font-semibold break-words">
            <SubjectWords subject={shown.subject} />
          </dd>
        </dl>
        <div className="p-3">
          <EmailPreview html={html} title="The newsletter as people get it" />
        </div>
      </div>
    </section>
  );
}

// ---- How it went --------------------------------------------------------------------------------

function Results({ nl, described }: { nl: NewsletterRow; described: Described }) {
  const s = nl.stats;
  const figures: { label: string; value: number; tip?: string }[] = [
    { label: "Got it", value: s.sent },
    ...(s.going ? [{ label: "Still going out", value: s.going }] : []),
    { label: "Replied", value: s.replied, tip: "Answered this email (an out-of-office doesn't count)." },
    { label: "Unsubscribed", value: s.unsubscribed, tip: "Used this email's unsubscribe link: nothing is emailed to them again." },
    { label: "Not delivered", value: s.failed, tip: "Gmail couldn't deliver it: the address bounced or the server refused it." },
    { label: "Not sent", value: s.notSent, tip: "They opted out or were removed before it reached them, or it was stopped." },
  ];
  return (
    <Panel id="nl-results" title="How it went" description={described.result ?? undefined}>
      <div className="px-5 py-4">
        {nl.status === "sending" && described.progress !== null && <Progress value={described.progress} label="How far it has got" />}
        <dl className="mt-1 grid grid-cols-2 gap-y-4 sm:grid-cols-3 xl:grid-cols-6 xl:divide-x">
          {figures.map((f) => (
            <div key={f.label} className="min-w-0 xl:px-4 xl:first:pl-0">
              <dt className="flex items-center gap-0.5 text-[13px] text-muted-foreground">
                {f.label}
                {f.tip && <InfoTip label={f.label.toLowerCase()}>{f.tip}</InfoTip>}
              </dt>
              <dd className="text-2xl font-bold">{n(f.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Panel>
  );
}

type PeopleFilter = "all" | "replied" | "unsubscribed" | "missed";

function PeoplePanel({ people, total }: { people: RecipientView[]; total: number }) {
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const counts = {
    replied: people.filter((p) => p.replied).length,
    unsubscribed: people.filter((p) => p.unsubscribed).length,
    missed: people.filter((p) => p.state === "failed" || p.state === "not_sent").length,
  };
  const shown = people.filter((p) =>
    filter === "all" ? true : filter === "replied" ? p.replied : filter === "unsubscribed" ? p.unsubscribed : p.state === "failed" || p.state === "not_sent",
  );
  const options = [
    { key: "all" as const, label: "Everyone" },
    ...(counts.replied ? [{ key: "replied" as const, label: `Replied (${n(counts.replied)})` }] : []),
    ...(counts.unsubscribed ? [{ key: "unsubscribed" as const, label: `Unsubscribed (${n(counts.unsubscribed)})` }] : []),
    ...(counts.missed ? [{ key: "missed" as const, label: `Didn't get it (${n(counts.missed)})` }] : []),
  ];
  return (
    <Panel
      id="nl-people"
      title="Who it went to"
      description={people.length < total ? `The first ${n(people.length)} of ${n(total)}: who replied first, then who unsubscribed, then who didn't get it.` : undefined}
      actions={options.length > 1 ? <Segmented label="Show" options={options} value={filter} onChange={setFilter} /> : undefined}
    >
      {shown.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">Nobody yet.</p>
      ) : (
        <ul className="max-h-[32rem] divide-y overflow-y-auto">
          {shown.map((p) => (
            <li key={p.personId} className="flex items-center justify-between gap-4 px-5 py-2.5">
              <div className="min-w-0">
                <Link
                  href={`/leads/${p.personId}`}
                  className="block truncate text-sm font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {displayName({ full_name: p.name, email: p.email, phone: null })}
                </Link>
                {/* Why it didn't reach them, when it didn't; else their address. */}
                <p className="truncate text-[13px] text-muted-foreground" title={p.email}>
                  {p.note ? (p.state === "not_sent" ? skipReason(p.note) : p.note) : p.email}
                </p>
              </div>
              <p className="shrink-0 text-right text-[13px]">
                {p.replied ? (
                  <span className="font-semibold">Replied</span>
                ) : p.unsubscribed ? (
                  <span className="font-semibold">Unsubscribed</span>
                ) : (
                  <span className="text-muted-foreground">{p.state === "sent" ? "Got it" : p.state === "going" ? "Going out" : p.state === "failed" ? "Not delivered" : "Not sent"}</span>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---- Scheduling ---------------------------------------------------------------------------------

type When = { kind: "now" } | { kind: "later"; day: string; time: string };

function ScheduleDialog({
  name,
  people,
  dailyCap,
  waiting,
  today,
  later,
  mailFrom,
  busy,
  onClose,
  onSchedule,
}: {
  name: string;
  people: number;
  dailyCap: number;
  waiting: string | null;
  today: string;
  later: { day: string; time: string };
  mailFrom: string;
  busy: boolean;
  onClose: () => void;
  onSchedule: (w: When) => void;
}) {
  const [kind, setKind] = useState<"now" | "later">("now");
  const [day, setDay] = useState(later.day);
  const [time, setTime] = useState(later.time);
  const when: When = kind === "now" ? { kind } : { kind, day, time };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSchedule(when);
          }}
          className="flex flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>Send “{name}”</DialogTitle>
            <DialogDescription>
              To {peopleWord(people)} from {mailFrom}, at most {PER_MINUTE} a minute: {paceLabel(people, perDay(dailyCap))} in all.
            </DialogDescription>
          </DialogHeader>
          <Segmented
            label="When"
            options={[
              { key: "now", label: "Now" },
              { key: "later", label: "Later" },
            ]}
            value={kind}
            onChange={setKind}
          />
          {kind === "later" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="nl-day" className={fieldLabel}>
                  Day
                </label>
                <Input id="nl-day" type="date" required min={today} value={day} onChange={(e) => setDay(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="nl-time" className={fieldLabel}>
                  Time (New York)
                </label>
                <Input id="nl-time" type="time" required step={300} value={time} onChange={(e) => setTime(e.target.value)} />
              </div>
            </div>
          )}
          {waiting && (
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>
                Right now it would wait: {waiting.charAt(0).toLowerCase() + waiting.slice(1)} If it can&apos;t start within a day of its time, it isn&apos;t sent.
              </span>
            </p>
          )}
          <DialogFooter className="gap-2 sm:justify-start">
            <Button type="submit" disabled={busy || (kind === "later" && (!day || !time))}>
              {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
              {kind === "now" ? `Send to ${peopleWord(people)}` : "Schedule it"}
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Not yet
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
