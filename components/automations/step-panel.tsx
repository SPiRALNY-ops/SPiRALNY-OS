"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AUTOMATION_FIELDS, type Step } from "@/lib/automations/definition";
import { describeStep } from "@/lib/automations/describe";
import { emailPreviewHtml } from "@/lib/automations/preview";
import { stepTypeWords } from "@/lib/automations/validate";
import { STAGES } from "@/lib/leads/types";
import { MERGE_FIELDS } from "@/lib/messaging/render";
import { smsSegments } from "@/lib/messaging/sms";
import { cn } from "@/lib/utils";
import { Checks, ConditionEditor, TagInput } from "./conditions";
import { LATE_CHOICES, STEP_ICON } from "./config";
import { EmailPreview } from "./email-preview";

const label = "text-sm font-semibold";
const hint = "text-xs text-muted-foreground";
const select = "h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm";

type Ctx = { tags: string[]; meeting: boolean; formTrigger: boolean; companyAddress: string };

/**
 * The chosen step, to change: its own fields in plain words, a live preview of an email, and
 * move up, move down or remove (removing asks first; an "if" takes its paths with it).
 */
export function StepPanel({
  step: s,
  onChange,
  onMove,
  onRemove,
  canUp,
  canDown,
  problem,
  ctx,
}: {
  step: Step;
  onChange: (next: Step) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  canUp: boolean;
  canDown: boolean;
  problem?: string;
  ctx: Ctx;
}) {
  const [confirm, setConfirm] = useState(false);
  const Icon = STEP_ICON[s.type];
  const set = (patch: Partial<Step>) => onChange({ ...s, ...patch } as Step);
  return (
    <section aria-labelledby="panel-title" className="flex flex-col gap-5">
      <header className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 id="panel-title" className="text-lg font-bold">
            {stepTypeWords(s.type)}
          </h2>
          <p className={cn(hint, "break-words")}>{describeStep(s).text}</p>
        </div>
      </header>
      {problem && <p className="rounded-xl border border-bad px-3 py-2 text-sm font-semibold text-bad">{problem}</p>}

      {s.type === "email" && <EmailFields s={s} set={set} ctx={ctx} />}
      {s.type === "text" && <TextFields s={s} set={set} ctx={ctx} />}
      {s.type === "alert" && (
        <>
          <Words id={`alert-${s.id}`} label="The text to the team" value={s.text} onChange={(text) => set({ text })} rows={4} ctx={ctx} max={600} />
          <p className={hint}>It goes to whoever the lead is assigned to (or everyone with alerts on), at once, day or night.</p>
        </>
      )}
      {s.type === "wait" && <WaitFields s={s} onChange={onChange} />}
      {s.type === "before_appointment" && <MeetingWait s={s} set={set} />}
      {s.type === "if" && (
        <div className="flex flex-col gap-2">
          <p className={label}>Takes the “Yes” path if the lead…</p>
          <ConditionEditor idBase={s.id} value={s.when} onChange={(when) => set({ when: when ?? { hasEmail: true } })} tags={ctx.tags} empty="Add a check: without one, every lead takes “Yes”." />
          <p className={hint}>Checked when it gets here, with the lead as they are then. Both paths carry on with the steps after this one.</p>
        </div>
      )}
      {(s.type === "add_tag" || s.type === "remove_tag") && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`tag-${s.id}`} className={label}>
            The tag
          </label>
          <TagInput id={`tag-${s.id}`} value={s.tag} onChange={(tag) => set({ tag })} tags={ctx.tags} />
          <p className={hint}>{s.type === "add_tag" ? "A new tag is made if there's none by this name." : "Nothing happens if they don't have it."}</p>
        </div>
      )}
      {s.type === "stage" && (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`stage-${s.id}`} className={label}>
              Move them to
            </label>
            <select id={`stage-${s.id}`} value={s.to} onChange={(e) => set({ to: e.target.value as typeof s.to })} className={select}>
              {STAGES.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <p className={label}>Only if they&apos;re in</p>
            <Checks
              label="Only from these stages"
              options={STAGES.filter((x) => x.key !== s.to).map((x) => ({ value: x.key, label: x.label }))}
              value={s.onlyFrom ?? []}
              onChange={(v) => set({ onlyFrom: v.length ? (v as typeof s.onlyFrom) : undefined })}
            />
            <p className={hint}>None ticked: from any stage.</p>
          </div>
        </>
      )}
      {s.type === "task" && (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`task-${s.id}`} className={label}>
              The task
            </label>
            <Input id={`task-${s.id}`} value={s.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`due-${s.id}`} className={label}>
              Due
            </label>
            <select
              id={`due-${s.id}`}
              value={s.dueInDays ?? ""}
              onChange={(e) => set({ dueInDays: e.target.value === "" ? undefined : Number(e.target.value) })}
              className={select}
            >
              <option value="">No due day</option>
              <option value={0}>The same day</option>
              {[1, 2, 3, 7, 14].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "The next day" : `${n} days later`}
                </option>
              ))}
            </select>
            <p className={hint}>For whoever the lead is assigned to.</p>
          </div>
        </>
      )}
      {s.type === "end" && <p className="text-sm">Nothing after this runs for the lead: the automation is finished for them here.</p>}

      <footer className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button variant="outline" size="sm" disabled={!canUp} onClick={() => onMove(-1)}>
          <ArrowUp aria-hidden className="size-4" />
          Move up
        </Button>
        <Button variant="outline" size="sm" disabled={!canDown} onClick={() => onMove(1)}>
          <ArrowDown aria-hidden className="size-4" />
          Move down
        </Button>
        {confirm ? (
          <span role="group" aria-label="Remove this step" className="flex flex-wrap items-center gap-2 text-sm">
            {s.type === "if" ? "Remove it and both paths under it?" : "Remove this step?"}
            <Button size="sm" onClick={onRemove}>
              Remove
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
              Keep it
            </Button>
          </span>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setConfirm(true)} className="ml-auto">
            <Trash2 aria-hidden className="size-4" />
            Remove
          </Button>
        )}
      </footer>
    </section>
  );
}

// ---- words with "Insert a field" -------------------------------------------------------------

function Words({ id, label: l, value, onChange, rows, ctx, max }: { id: string; label: string; value: string; onChange: (v: string) => void; rows: number; ctx: Ctx; max: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fields = [
    ...MERGE_FIELDS.filter((f) => !f.key.startsWith("my_")).map((f) => ({ key: f.key === "first_name" ? "first_name|there" : f.key, label: f.label })),
    ...AUTOMATION_FIELDS.filter((f) => (f.key.startsWith("appointment_") ? ctx.meeting : f.key === "form_name" ? ctx.formTrigger : true)),
  ];
  const insert = (key: string) => {
    const el = ref.current;
    const token = `{{${key}}}`;
    if (!el) return onChange(value + token);
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label htmlFor={id} className={label}>
          {l}
        </label>
        <select aria-label={`Insert a field into ${l.toLowerCase()}`} value="" onChange={(e) => e.target.value && insert(e.target.value)} className="h-8 rounded-md border border-input bg-card px-2 text-xs">
          <option value="">Insert a field…</option>
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      <Textarea ref={ref} id={id} value={value} rows={rows} maxLength={max} onChange={(e) => onChange(e.target.value)} className="font-normal" />
    </div>
  );
}

function Late({ id, value, onChange }: { id: string; value: number; onChange: (m: number) => void }) {
  const known = LATE_CHOICES.some((c) => c.minutes === value);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={label}>
        If it can&apos;t go on time
      </label>
      <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} className={select}>
        {!known && <option value={value}>Within {value} minutes, or skip it</option>}
        {LATE_CHOICES.map((c) => (
          <option key={c.minutes} value={c.minutes}>
            {c.label}
          </option>
        ))}
      </select>
      <p className={hint}>A reminder an hour after the meeting is no use, so late sends are skipped, not sent late.</p>
    </div>
  );
}

function EmailFields({ s, set, ctx }: { s: Extract<Step, { type: "email" }>; set: (p: Partial<Step>) => void; ctx: Ctx }) {
  const [preview, setPreview] = useState(false);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`subject-${s.id}`} className={label}>
          Subject
        </label>
        <Input id={`subject-${s.id}`} value={s.subject} maxLength={200} onChange={(e) => set({ subject: e.target.value })} />
      </div>
      <Words id={`body-${s.id}`} label="The email" value={s.body} onChange={(body) => set({ body })} rows={12} ctx={ctx} max={20_000} />
      <p className={hint}>A blank line starts a new paragraph. A line that&apos;s only [Button words](https://…) becomes a button.</p>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={preview}
          onClick={() => setPreview((v) => !v)}
          className="self-start text-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {preview ? "Hide the preview" : "See it as a lead will"}
        </button>
        {preview && <LivePreview body={s.body} companyAddress={ctx.companyAddress} />}
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={label}>Kind of email</legend>
        {(
          [
            ["automated", "About their inquiry or application"],
            ["marketing", "Marketing: a newsletter or an offer"],
          ] as const
        ).map(([v, l]) => (
          <label key={v} className="inline-flex min-h-6 items-center gap-2 text-sm">
            <input type="radio" name={`purpose-${s.id}`} checked={(s.purpose ?? "automated") === v} onChange={() => set({ purpose: v === "automated" ? undefined : v })} className="size-4 accent-[var(--primary)]" />
            {l}
          </label>
        ))}
        <p className={hint}>Either way it carries Spiral NY&apos;s address and an unsubscribe link, and goes out from info@.</p>
      </fieldset>
      <Late id={`late-${s.id}`} value={s.maxLateMinutes} onChange={(m) => set({ maxLateMinutes: m })} />
    </>
  );
}

/** The preview catches up once typing pauses, so typing never waits on the email being redrawn. */
function LivePreview({ body, companyAddress }: { body: string; companyAddress: string }) {
  const [shown, setShown] = useState(body);
  useEffect(() => {
    const t = setTimeout(() => setShown(body), 350);
    return () => clearTimeout(t);
  }, [body]);
  const html = useMemo(() => emailPreviewHtml(shown, [], companyAddress), [shown, companyAddress]);
  return <EmailPreview html={html} />;
}

function TextFields({ s, set, ctx }: { s: Extract<Step, { type: "text" }>; set: (p: Partial<Step>) => void; ctx: Ctx }) {
  const seg = smsSegments(s.body);
  return (
    <>
      <Words id={`text-${s.id}`} label="The text" value={s.body} onChange={(body) => set({ body })} rows={5} ctx={ctx} max={1600} />
      <p className={hint}>
        {seg.length} characters, {seg.texts === 1 ? "1 text" : `${seg.texts} texts`}
        {seg.encoding === "UCS-2" ? " (an emoji or special character makes each text shorter)" : ""}. Merge fields count as their usual length.
      </p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={label}>At night (8 PM to 9 AM their time)</legend>
        {(
          [
            ["defer", "Wait for the morning, then send it"],
            ["skip", "Skip it"],
          ] as const
        ).map(([v, l]) => (
          <label key={v} className="inline-flex min-h-6 items-center gap-2 text-sm">
            <input type="radio" name={`quiet-${s.id}`} checked={s.quietHours === v} onChange={() => set({ quietHours: v })} className="size-4 accent-[var(--primary)]" />
            {l}
          </label>
        ))}
      </fieldset>
      <Late id={`late-${s.id}`} value={s.maxLateMinutes} onChange={(m) => set({ maxLateMinutes: m })} />
    </>
  );
}

type WaitMode = "for" | "until" | "days_then";
type Unit = "minutes" | "hours" | "days";

function WaitFields({ s, onChange }: { s: Extract<Step, { type: "wait" }>; onChange: (s: Step) => void }) {
  const mode: WaitMode = s.at && s.days ? "days_then" : s.at ? "until" : "for";
  const unit: Unit = s.days ? "days" : s.hours ? "hours" : "minutes";
  const amount = s.days ?? s.hours ?? s.minutes ?? 1;
  const put = (m: WaitMode, a: number, u: Unit, at: string | undefined) =>
    onChange(
      m === "for"
        ? { id: s.id, type: "wait", [u]: Math.max(1, Math.round(a)) }
        : m === "until"
          ? { id: s.id, type: "wait", at: at ?? "10:00" }
          : { id: s.id, type: "wait", days: Math.max(1, Math.round(a)), at: at ?? "10:00" },
    );
  return (
    <>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={label}>Wait</legend>
        {(
          [
            ["for", "For a while"],
            ["until", "Until a time of day"],
            ["days_then", "Some days, then until a time of day"],
          ] as const
        ).map(([v, l]) => (
          <label key={v} className="inline-flex min-h-6 items-center gap-2 text-sm">
            <input type="radio" name={`wait-${s.id}`} checked={mode === v} onChange={() => put(v, v === "days_then" ? Math.max(1, s.days ?? 1) : amount, unit, s.at)} className="size-4 accent-[var(--primary)]" />
            {l}
          </label>
        ))}
      </fieldset>
      {mode !== "until" && (
        <div className="flex items-end gap-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`amount-${s.id}`} className={label}>
              How long
            </label>
            <Input id={`amount-${s.id}`} type="number" min={1} max={366} value={mode === "days_then" ? (s.days ?? 1) : amount} onChange={(e) => put(mode, Number(e.target.value) || 1, mode === "days_then" ? "days" : unit, s.at)} className="w-24" />
          </div>
          {mode === "for" ? (
            <select aria-label="Minutes, hours or days" value={unit} onChange={(e) => put("for", amount, e.target.value as Unit, undefined)} className={cn(select, "w-auto")}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          ) : (
            <span className="pb-2 text-sm">days</span>
          )}
        </div>
      )}
      {mode !== "for" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`at-${s.id}`} className={label}>
            {mode === "until" ? "Until" : "Then until"}
          </label>
          <Input id={`at-${s.id}`} type="time" value={s.at ?? "10:00"} onChange={(e) => e.target.value && put(mode, s.days ?? 1, "days", e.target.value)} className="w-36" />
          <p className={hint}>New York time. If it&apos;s already past that time, it waits for tomorrow&apos;s.</p>
        </div>
      )}
      {unit === "days" && mode === "for" && <p className={hint}>Days keep the same clock time, even when the clocks change.</p>}
    </>
  );
}

function MeetingWait({ s, set }: { s: Extract<Step, { type: "before_appointment" }>; set: (p: Partial<Step>) => void }) {
  const abs = Math.abs(s.minutes);
  const unit: Unit = abs && abs % 1440 === 0 ? "days" : abs && abs % 60 === 0 ? "hours" : "minutes";
  const per = unit === "days" ? 1440 : unit === "hours" ? 60 : 1;
  const amount = abs / per;
  const after = s.minutes < 0;
  const put = (a: number, u: Unit, isAfter: boolean) => set({ minutes: Math.round(a * (u === "days" ? 1440 : u === "hours" ? 60 : 1)) * (isAfter ? -1 : 1) });
  return (
    <div className="flex flex-col gap-1.5">
      <p className={label}>Wait until</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="How long" type="number" min={0} max={10080} value={amount} onChange={(e) => put(Math.max(0, Number(e.target.value) || 0), unit, after)} className="w-24" />
        <select aria-label="Minutes, hours or days" value={unit} onChange={(e) => put(amount, e.target.value as Unit, after)} className={cn(select, "w-auto")}>
          <option value="minutes">minutes</option>
          <option value="hours">hours</option>
          <option value="days">days</option>
        </select>
        <select aria-label="Before or after the meeting" value={after ? "after" : "before"} onChange={(e) => put(amount, unit, e.target.value === "after")} className={cn(select, "w-auto")}>
          <option value="before">before the meeting</option>
          <option value="after">after it starts</option>
        </select>
      </div>
      <p className={hint}>If the meeting moves, this moves with it; if it&apos;s canceled, the automation stops for that meeting. A time already past is skipped.</p>
    </div>
  );
}
