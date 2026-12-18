"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TokenEditor, type TokenField } from "@/components/ui/token-editor";
import { attachmentName, sizeWords } from "@/lib/automations/attachments";
import { AUTOMATION_FIELDS, replyAddressProblem, REPLY_TO_MAX, type Step } from "@/lib/automations/definition";
import { describeStep } from "@/lib/automations/describe";
import { StepWords } from "./step-words";
import { emailPreviewHtml } from "@/lib/automations/preview";
import { stepTypeWords } from "@/lib/automations/validate";
import { STAGES } from "@/lib/leads/types";
import { MERGE_FIELDS } from "@/lib/messaging/render";
import { smsSegments } from "@/lib/messaging/sms";
import { cn } from "@/lib/utils";
import { Checks, ConditionEditor, TagInput, toRules } from "./conditions";
import { LATE_CHOICES, STEP_ICON } from "./config";
import { AttachedFiles } from "./attached-files";
import { EmailPreview } from "./email-preview";
import { EmailFiles, type FileSlot, type Uploaded } from "./files";

const label = "text-sm font-semibold";
const hint = "text-xs text-muted-foreground";
const select = "h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm";

type Ctx = {
  tags: string[];
  meeting: boolean;
  formTrigger: boolean;
  companyAddress: string;
  /** The automation's files (Details, Files), the ones uploaded, and whether this person may upload. */
  files: FileSlot[];
  uploaded: Uploaded;
  canUpload: boolean;
  /** Uploads a new PDF and attaches it to this email. */
  uploadNew: (file: File) => Promise<void>;
};

/** Steps whose words are edited in the panel: titled by what they do, not by those words again. */
const WORDY_TITLE = { email: "Send an email", text: "Send a text", alert: "Text the team" } as const;

/**
 * The chosen step, to change: its own fields in plain words, a live preview of an email, and
 * move up, move down or remove (removing asks first; an "if" takes its paths with it).
 */
export function StepPanel({
  step: s,
  check,
  onChange,
  onMove,
  onRemove,
  canUp,
  canDown,
  problem,
  ctx,
}: {
  step: Step;
  /** A check in a row of checks: the name its card wears ("Check 2"), so the panel calls it the same. */
  check?: string;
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
  const wordy = s.type in WORDY_TITLE;
  return (
    <section aria-labelledby="panel-title" className="flex flex-col gap-5">
      <header className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
          <Icon aria-hidden className="size-4" />
        </span>
        {/* What kind of step, quietly; then the step in its own words, as the title. A step whose words are
            edited just below (an email, a text, a team alert) isn't titled with them twice: its title is its kind. */}
        <div className="min-w-0">
          <p id="panel-kind" className={cn("text-xs font-semibold text-muted-foreground", wordy && "sr-only")}>
            {check ?? stepTypeWords(s.type)}
          </p>
          <h2 id="panel-title" className="text-base leading-snug font-bold break-words">
            {wordy ? WORDY_TITLE[s.type as keyof typeof WORDY_TITLE] : <StepWords text={describeStep(s).text} />}
          </h2>
        </div>
      </header>
      {problem && <p className="rounded-xl border border-bad px-3 py-2 text-sm font-semibold text-bad">{problem}</p>}

      {s.type === "email" && <EmailFields s={s} set={set} ctx={ctx} />}
      {s.type === "text" && <TextFields s={s} set={set} ctx={ctx} />}
      {s.type === "alert" && (
        <>
          <Words id={`alert-${s.id}`} label="The text to the team" value={s.text} onChange={(text) => set({ text })} rows={4} ctx={ctx} />
          <p className={hint}>It goes to whoever the lead is assigned to (or everyone with alerts on), at once, day or night.</p>
        </>
      )}
      {s.type === "wait" && <WaitFields s={s} onChange={onChange} />}
      {s.type === "before_appointment" && <MeetingWait s={s} set={set} />}
      {s.type === "if" && (
        <div className="flex flex-col gap-2">
          {/* A check the rows can't show is the title's words already: no "if the lead…" before a box without them. */}
          {(!s.when || toRules(s.when)) && <p className={label}>{check ? "Takes its “If it fits” path if the lead…" : "Takes the “Yes” path if the lead…"}</p>}
          <ConditionEditor idBase={s.id} value={s.when} onChange={(when) => set({ when })} tags={ctx.tags} empty="Add a check: until there is one, it can’t be published." wordsAbove />
          <p className={hint}>
            {check
              ? "Checked when it gets here, with the lead as they are then. If it doesn’t fit, the next check is tried, and after the last, “Otherwise”. Every path carries on with the steps after the checks."
              : "Checked when it gets here, with the lead as they are then. Both paths carry on with the steps after this one."}
          </p>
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

/** The fields an automation's words can use here (meeting ones only after a meeting, form ones only after a form). */
function fieldsFor(ctx: Ctx): TokenField[] {
  return [
    ...MERGE_FIELDS.filter((f) => !f.key.startsWith("my_")).map((f) => ({ key: f.key, label: f.label, fallback: f.key === "first_name" ? "there" : undefined })),
    ...AUTOMATION_FIELDS.filter((f) => (f.key.startsWith("appointment_") ? ctx.meeting : f.key.startsWith("form_") ? ctx.formTrigger : true)).map((f) => ({
      key: f.key,
      label: f.label,
      // Their Welcome form, and (after a sign-up) the page they were on, can be where a link goes.
      asLink: f.key === "onboarding_link" || f.key === "form_page",
      fallback: f.key === "form_page" ? "https://spiralny.com/100-commission-brokerage/" : undefined,
    })),
  ];
}

/** Words with fields (and, in an email, links) shown as chips. */
function Words({ id, label: l, value, onChange, rows, ctx, links = false }: { id: string; label: string; value: string; onChange: (v: string) => void; rows: number; ctx: Ctx; links?: boolean }) {
  return <TokenEditor id={id} label={l} labelClassName={label} value={value} onChange={onChange} fields={fieldsFor(ctx)} links={links} rows={rows} />;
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
  const carried = (s.attachments ?? []).map((k) => {
    const up = ctx.uploaded.get(k);
    return { name: attachmentName(ctx.files.find((f) => f.key === k)?.label ?? k), size: up ? sizeWords(up.sizeBytes) : undefined, missing: !up };
  });
  return (
    <>
      <TokenEditor id={`subject-${s.id}`} label="Subject" labelClassName={label} value={s.subject} onChange={(subject) => set({ subject })} fields={fieldsFor(ctx)} multiline={false} />
      <Words id={`body-${s.id}`} label="The email" value={s.body} onChange={(body) => set({ body })} rows={12} ctx={ctx} links />
      <p className={hint}>A blank line starts a new paragraph. A link alone on its line becomes a button. Click a field or a link to change it.</p>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={preview}
          onClick={() => setPreview((v) => !v)}
          className="self-start text-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {preview ? "Hide the preview" : "See it as a lead will"}
        </button>
        {preview && (
          <>
            <LivePreview body={s.body} companyAddress={ctx.companyAddress} />
            <AttachedFiles files={carried} />
          </>
        )}
      </div>
      <EmailFiles
        step={s}
        slots={ctx.files}
        uploaded={ctx.uploaded}
        canUpload={ctx.canUpload}
        onAttach={(key) => set({ attachments: [...(s.attachments ?? []), key] })}
        onDetach={(key) => {
          const rest = (s.attachments ?? []).filter((k) => k !== key);
          set({ attachments: rest.length ? rest : undefined });
        }}
        onUploadNew={ctx.uploadNew}
      />
      <ReplyTo s={s} set={set} />
      <fieldset className="flex flex-col gap-1.5">
        <legend className={label}>Kind of email</legend>
        {(
          [
            ["automated", "About their inquiry or application"],
            ["marketing", "Marketing: a newsletter or an offer"],
          ] as const
        ).map(([v, l]) => (
          <label key={v} className="inline-flex min-h-6 items-center gap-2 text-sm">
            <input type="radio" name={`purpose-${s.id}`} checked={(s.purpose ?? "automated") === v} onChange={() => set({ purpose: v === "automated" ? undefined : v })} className="size-4 shrink-0 accent-[var(--primary)]" />
            {l}
          </label>
        ))}
        <p className={hint}>Either way it carries Spiral NY&apos;s address and an unsubscribe link, and goes out from info@.</p>
      </fieldset>
      <Late id={`late-${s.id}`} value={s.maxLateMinutes} onChange={(m) => set({ maxLateMinutes: m })} />
    </>
  );
}

const replyList = (words: string) =>
  words
    .split(/[\s,;]+/)
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);

/** Where their replies go (Reply-To): blank is info@, as every email; a few of Spiral NY's own addresses otherwise. */
function ReplyTo({ s, set }: { s: Extract<Step, { type: "email" }>; set: (p: Partial<Step>) => void }) {
  const saved = (s.replyTo ?? []).join(", ");
  const [words, setWords] = useState(saved);
  // Undo (or Discard) changes the step under it: show what it holds now (what's being typed stays).
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    if (replyList(words).join(", ") !== saved) setWords(saved);
  }
  const list = replyList(words);
  const problem = list.map(replyAddressProblem).find(Boolean) ?? (list.length > REPLY_TO_MAX ? `At most ${REPLY_TO_MAX} addresses.` : null);
  const id = `reply-to-${s.id}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={label}>
        Their replies go to
      </label>
      <input
        id={id}
        value={words}
        placeholder="info@spiralny.com"
        inputMode="email"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={`${id}-hint${problem ? ` ${id}-problem` : ""}`}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => {
          setWords(e.target.value);
          const next = replyList(e.target.value);
          set({ replyTo: next.length ? next : undefined });
        }}
        className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
      />
      {problem && (
        <p id={`${id}-problem`} className="text-sm font-semibold text-bad">
          {problem}
        </p>
      )}
      <p id={`${id}-hint`} className={hint}>
        Blank: info@, like every email. Or up to {REPLY_TO_MAX} of Spiral NY&apos;s own addresses, separated by commas: a reply can carry documents like a W-9.
      </p>
    </div>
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
      <Words id={`text-${s.id}`} label="The text" value={s.body} onChange={(body) => set({ body })} rows={5} ctx={ctx} />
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
            <input type="radio" name={`quiet-${s.id}`} checked={s.quietHours === v} onChange={() => set({ quietHours: v })} className="size-4 shrink-0 accent-[var(--primary)]" />
            {l}
          </label>
        ))}
      </fieldset>
      <Late id={`late-${s.id}`} value={s.maxLateMinutes} onChange={(m) => set({ maxLateMinutes: m })} />
    </>
  );
}

/**
 * A whole number typed in place: the box keeps exactly what's typed (empty, or on the way to "15"),
 * and the step changes only when it reads as a number in range, so clearing it never saves 1 first.
 */
function AmountInput({ value, min, max, onCommit, ...props }: { value: number; min: number; max: number; onCommit: (n: number) => void } & Omit<React.ComponentProps<typeof Input>, "value" | "onChange" | "min" | "max" | "type">) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    // Changed from outside (Undo, another control): show the new number.
    setShown(value);
    if (Number(text) !== value) setText(String(value));
  }
  return (
    <Input
      {...props}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={text}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        const n = Number(t);
        if (t.trim() !== "" && Number.isInteger(n) && n >= min && n <= max) onCommit(n);
      }}
      onBlur={() => setText(String(value))}
    />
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
            <input type="radio" name={`wait-${s.id}`} checked={mode === v} onChange={() => put(v, v === "days_then" ? Math.max(1, s.days ?? 1) : amount, unit, s.at)} className="size-4 shrink-0 accent-[var(--primary)]" />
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
            <AmountInput
              id={`amount-${s.id}`}
              min={1}
              max={366}
              value={mode === "days_then" ? (s.days ?? 1) : amount}
              onCommit={(n) => put(mode, n, mode === "days_then" ? "days" : unit, s.at)}
              className="w-24"
            />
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
  const derived: Unit = abs && abs % 1440 === 0 ? "days" : abs && abs % 60 === 0 ? "hours" : "minutes";
  // The unit chosen stays while the number changes (0 hours is still hours), unless the minutes
  // can't be said in it.
  const [chosen, setChosen] = useState<Unit>(derived);
  const perOf = (u: Unit) => (u === "days" ? 1440 : u === "hours" ? 60 : 1);
  const unit: Unit = abs % perOf(chosen) === 0 ? chosen : derived;
  const per = perOf(unit);
  const amount = abs / per;
  const after = s.minutes < 0;
  const put = (a: number, u: Unit, isAfter: boolean) => set({ minutes: Math.round(a * (u === "days" ? 1440 : u === "hours" ? 60 : 1)) * (isAfter ? -1 : 1) });
  return (
    <div className="flex flex-col gap-1.5">
      <p className={label}>Wait until</p>
      <div className="flex flex-wrap items-center gap-2">
        <AmountInput aria-label="How long" min={0} max={10080} value={amount} onCommit={(n) => put(n, unit, after)} className="w-24" />
        <select
          aria-label="Minutes, hours or days"
          value={unit}
          onChange={(e) => {
            setChosen(e.target.value as Unit);
            put(amount, e.target.value as Unit, after);
          }}
          className={cn(select, "w-auto")}
        >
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
