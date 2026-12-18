"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { saveFormAction } from "@/app/(os)/settings/form-actions";
import { PublicForm } from "@/components/forms/public-form";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { LeaveDialog, useUnsavedChanges } from "@/components/shell/unsaved-changes";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Segmented } from "@/components/ui/segmented";
import { panelId, tabId, UnderlineTabs } from "@/components/ui/underline-tabs";
import {
  DEFAULT_SMS_CONSENT,
  FIELD_TARGETS,
  FIELD_TYPES,
  FormDefinitionSchema,
  formProblems,
  targetFits,
  WELCOME_ACCOUNTS,
  type Field,
  type FieldType,
  type FormDefinition,
} from "@/lib/forms/definition";
import type { EntryView, FormRow } from "@/lib/forms/store";
import { cn } from "@/lib/utils";
import { fieldLabel, hint } from "./section";

type Entry = EntryView & { label: string };

const typeLabel = (t: FieldType) => FIELD_TYPES.find((x) => x.key === t)?.label ?? t;
const targetLabel = (t: string) => FIELD_TARGETS.find((x) => x.key === t)?.label.toLowerCase() ?? t;

const NEW_LABEL: Record<FieldType, string> = {
  text: "New question",
  long_text: "New question",
  email: "Email",
  phone: "Phone",
  select: "Choose one",
  checkbox: "I agree",
  sms_consent: DEFAULT_SMS_CONSENT,
  photo: "Upload a photo",
  password: "Create your password",
};

/** One form in Settings: its wording and questions (with a live preview), status, embed code, and what was sent. */
export function FormEditor({ form, origin, canEdit, entries }: { form: FormRow; origin: string; canEdit: boolean; entries: Entry[] }) {
  const [name, setName] = useState(form.name);
  const [status, setStatus] = useState(form.status);
  const [def, setDef] = useState<FormDefinition>(form.definition);
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<"edit" | "embed" | "sent">("edit");
  const base = `form-${form.slug}`;
  const { pending, run } = useLeadAction();
  const saved = JSON.stringify([form.name, form.status, form.definition]);
  const now = JSON.stringify([name, status, def]);
  // What was just saved counts as saved until the page's fresh copy arrives (so nothing asks in between).
  const [justSaved, setJustSaved] = useState<{ value: string; over: string } | null>(null);
  const dirty = now !== saved && !(justSaved?.value === now && justSaved.over === saved);
  const problems = useMemo(() => {
    const parsed = FormDefinitionSchema.safeParse(def);
    if (!parsed.success) return [parsed.error.issues[0]?.message ?? "Something in the form isn't right."];
    return [...formProblems(form.kind, parsed.data), ...(name.trim() ? [] : ["Give the form a name."])];
  }, [def, form.kind, name]);

  const set = (patch: Partial<FormDefinition>) => setDef((d) => ({ ...d, ...patch }));
  const setField = (key: string, patch: Partial<Field>) => setDef((d) => ({ ...d, fields: d.fields.map((f) => (f.key === key ? { ...f, ...patch } : f)) }));
  const move = (i: number, by: number) =>
    setDef((d) => {
      const fields = [...d.fields];
      const [f] = fields.splice(i, 1);
      fields.splice(i + by, 0, f);
      return { ...d, fields };
    });
  const add = (type: FieldType) => {
    let n = def.fields.length + 1;
    while (def.fields.some((f) => f.key === `${type}_${n}`)) n++;
    const key = type === "sms_consent" || type === "password" ? type : `${type}_${n}`;
    setDef((d) => ({ ...d, fields: [...d.fields, { key, type, label: NEW_LABEL[type], required: false, ...(type === "select" ? { options: ["First choice", "Second choice"] } : {}) }] }));
    setOpen(key);
  };
  const save = (then?: () => void) =>
    run(() => saveFormAction({ slug: form.slug, name, status, definition: def }), {
      onOk: () => {
        setJustSaved({ value: now, over: saved });
        toast.success("Form saved", { description: status === "active" ? "The changes are live." : "It's paused: nobody can send it." });
        then?.();
      },
    });
  const takeSaved = () => {
    setName(form.name);
    setStatus(form.status);
    setDef(form.definition);
  };
  const undo = () => {
    takeSaved();
    setOpen(null);
  };
  // Once the page's fresh copy arrives after a save, the form takes it (the server may tidy what was typed: a
  // number written out, spaces trimmed), so a tidied value never reads as a change.
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    if (justSaved?.value === now) {
      takeSaved();
      setJustSaved(null);
    }
  }
  // Leaving with changes not saved asks first (components/shell/unsaved-changes.tsx).
  const { leaving, leaveNow, stay } = useUnsavedChanges(canEdit && dirty);

  const hasConsent = def.fields.some((f) => f.type === "sms_consent");
  const embedId = `spiral-form-${form.slug}`;
  const snippet = `<iframe id="${embedId}" src="${origin}/f/${form.slug}?embed=1" title="${def.title.replace(/"/g, "&quot;")}" style="width:100%;border:0;min-height:640px" loading="lazy"></iframe>
<script>addEventListener("message",function(e){if(e.origin!=="${origin}"||!e.data||e.data.type!=="spiral-form:height")return;var f=document.getElementById("spiral-form-"+e.data.slug);if(f)f.style.height=e.data.height+"px"});</script>`;

  return (
    <div className="flex flex-col gap-6">
      <LeaveDialog
        leaving={leaving}
        busy={pending}
        description="Your changes to this form aren't saved. Save them to keep them, or leave them behind."
        saveLabel="Save and leave"
        onSaveAndLeave={(go) => {
          if (problems.length) return void toast.error(problems[0]);
          save(() => leaveNow(go));
        }}
        onDiscardAndLeave={(go) => {
          undo(); // nothing unsaved now, so nothing asks again
          leaveNow(go);
        }}
        onStay={stay}
      />
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col items-start gap-3">
        <h1 className="brand-underline text-2xl leading-tight font-bold tracking-tight">{form.name}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {form.kind === "welcome"
            ? "It opens from the single-use link in a new agent's welcome email, so only they can send it."
            : "Anyone can send it: put it on spiralny.com with the embed code (under “Put it on spiralny.com”)."}
          {canEdit ? "" : " Only Marcel or OpsLabs can change it."}
        </p>
        {form.kind !== "welcome" && (
          <a
            href={`/f/${form.slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-6 items-center gap-1.5 self-start text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            Open the form
            <ExternalLink aria-hidden className="size-3.5" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
        </div>
        {/* Whether it takes answers: saved with the other changes. */}
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <Segmented
            label="Taking answers"
            value={status}
            onChange={setStatus}
            disabled={!canEdit}
            options={[
              { key: "active", label: "Taking answers" },
              { key: "paused", label: "Paused" },
            ]}
          />
          <p className="text-xs text-muted-foreground">{status === "paused"
              ? "The form says it's closed for now."
              : form.kind === "welcome"
                ? "Only the person whose link it is, once, within 60 days."
                : "Anyone with the form can send it."}</p>
        </div>
      </header>

      <UnderlineTabs
        label="This form"
        base={base}
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "edit", label: "Questions and wording" },
          { key: "embed", label: "Put it on spiralny.com", hidden: form.kind === "welcome" },
          { key: "sent", label: "What was sent", count: entries.length || undefined },
        ]}
      />

      <div role="tabpanel" id={panelId(base, "edit")} aria-labelledby={tabId(base, "edit")} hidden={tab !== "edit"} className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,1fr)_38rem]">
        {/* On a wide screen the parts flow into two columns, and the preview keeps the real form's width. */}
        <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-8 2xl:block 2xl:columns-2 2xl:gap-10 2xl:[&>*]:mb-8 2xl:[&>*]:break-inside-avoid">
          <legend className="sr-only">Change the form</legend>

          <Part title="Wording">
            <Text id="form-name" label="Name in Spiral OS" value={name} onChange={setName} max={80} />
            <Text id="form-title" label="Heading" value={def.title} onChange={(v) => set({ title: v })} max={120} />
            <Text id="form-intro" label="A line under the heading" value={def.intro ?? ""} onChange={(v) => set({ intro: v || undefined })} max={1000} long optional />
            <Text id="form-submit" label="Button" value={def.submitLabel} onChange={(v) => set({ submitLabel: v })} max={40} />
            <Text id="form-thanks" label="After it's sent: heading" value={def.thanks.title} onChange={(v) => set({ thanks: { ...def.thanks, title: v } })} max={120} />
            <Text
              id="form-thanks-body"
              label="After it's sent: message"
              value={def.thanks.body ?? ""}
              onChange={(v) => set({ thanks: { ...def.thanks, body: v || undefined } })}
              max={1000}
              long
              optional
            />
          </Part>

          <Part flush title="Questions" note="In the order people see them. Answers that fill the lead's record are noted; the rest are kept as the form's answers.">
            <ol className="flex flex-col divide-y border-b">
              {def.fields.map((f, i) => (
                <li key={f.key} className="py-3 pr-3 pl-5 sm:py-4">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-sm font-semibold break-words">{f.label}</p>
                      <p className={cn(hint, "mt-0.5")}>
                        {typeLabel(f.type)}
                        {f.required ? ", required" : f.type === "sms_consent" ? ", never required" : ", optional"}
                        {f.target ? `, fills ${targetLabel(f.target)}` : ""}.
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center">
                      <IconButton label={`Move “${short(f.label)}” up`} disabled={i === 0} onClick={() => move(i, -1)}>
                        <ArrowUp aria-hidden className="size-4" />
                      </IconButton>
                      <IconButton label={`Move “${short(f.label)}” down`} disabled={i === def.fields.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDown aria-hidden className="size-4" />
                      </IconButton>
                      <IconButton label={`${open === f.key ? "Close" : "Change"} “${short(f.label)}”`} pressed={open === f.key} onClick={() => setOpen(open === f.key ? null : f.key)}>
                        <Pencil aria-hidden className="size-4" />
                      </IconButton>
                      <IconButton
                        label={`Remove “${short(f.label)}”`}
                        onClick={() => {
                          setDef((d) => ({ ...d, fields: d.fields.filter((x) => x.key !== f.key) }));
                          toast(`Removed “${short(f.label)}”`, { description: "Not saved yet: Undo changes brings it back." });
                        }}
                      >
                        <Trash2 aria-hidden className="size-4" />
                      </IconButton>
                    </div>
                  </div>
                  {open === f.key && <FieldEditor field={f} onChange={(patch) => setField(f.key, patch)} />}
                </li>
              ))}
            </ol>
            <div className="px-5 py-4">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" className="self-start">
                    <Plus aria-hidden />
                    Add a question
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56">
                  <DropdownMenuLabel>What kind of question</DropdownMenuLabel>
                  {FIELD_TYPES.filter(
                    (t) =>
                      (t.key !== "password" || (form.kind === "welcome" && !def.fields.some((f) => f.type === "password"))) &&
                      (t.key !== "sms_consent" || !hasConsent),
                  ).map((t) => (
                    <DropdownMenuItem key={t.key} onSelect={() => add(t.key)}>
                      {t.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </Part>

          {hasConsent && (
            <Part title="Texting consent links" note="Twilio's texting registration asks for the privacy policy and terms next to the consent.">
              <Text
                id="link-privacy"
                label="Privacy policy address"
                value={def.links?.privacy ?? ""}
                onChange={(v) => set({ links: { ...def.links, privacy: v || undefined } })}
                max={300}
                optional
                placeholder="https://spiralny.com/privacy-policy/"
              />
              <Text
                id="link-terms"
                label="Terms address"
                value={def.links?.terms ?? ""}
                onChange={(v) => set({ links: { ...def.links, terms: v || undefined } })}
                max={300}
                optional
                placeholder="https://spiralny.com/terms-of-use/"
              />
            </Part>
          )}

          {form.kind === "welcome" && (
            <Part title="After it's sent" note="Spiral OS asks someone on the team to approve before it sets anything up (each Google account costs a seat).">
              {(Object.keys(WELCOME_ACCOUNTS) as (keyof typeof WELCOME_ACCOUNTS)[]).map((k) => (
                <label key={k} className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={def.accounts?.includes(k) ?? false}
                    onChange={(e) => set({ accounts: e.target.checked ? [...(def.accounts ?? []), k] : (def.accounts ?? []).filter((x) => x !== k) })}
                    className="mt-0.5 size-4 accent-[var(--primary)]"
                  />
                  <span>Set up {WELCOME_ACCOUNTS[k].charAt(0).toLowerCase() + WELCOME_ACCOUNTS[k].slice(1)}</span>
                </label>
              ))}
              {!def.accounts?.length && <p className={hint}>Nothing is set up: the team gets their details and photo for the website profile.</p>}
            </Part>
          )}

        </fieldset>

        <section aria-labelledby="preview" className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-6 lg:self-start">
          <h2 id="preview" className="text-lg font-bold">
            Preview
          </h2>
          <p className={hint}>As people see it, with your unsaved changes. It checks answers but sends nothing.</p>
          <div className="force-light w-full max-w-xl rounded-2xl border p-5 sm:p-6">
            <PublicForm key={def.fields.map((f) => `${f.key}:${f.type}`).join("|")} slug={form.slug} definition={def} stamp="" token="" prefill={{}} embed={false} preview needsContact={form.kind !== "welcome"} />
          </div>
        </section>
      </div>

      {canEdit && (dirty || problems.length > 0) && (
        <div data-change-bar className="sticky bottom-3 z-10 flex flex-col gap-2 rounded-2xl border bg-card p-3 shadow-lg sm:flex-row sm:items-center sm:justify-between sm:p-4">
          <p className="text-sm" role={problems.length ? "alert" : "status"}>
            {problems.length ? <span className="font-semibold text-bad">{problems[0]}</span> : "You have changes that aren't saved yet."}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!dirty || pending} onClick={undo}>
              Undo changes
            </Button>
            <Button size="sm" disabled={!dirty || problems.length > 0 || pending} onClick={() => save()}>
              {pending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      )}

      {form.kind !== "welcome" && tab === "embed" ? (
        <section role="tabpanel" id={panelId(base, "embed")} aria-labelledby={tabId(base, "embed")} className="flex flex-col gap-3">
          <h2 className="sr-only">Put it on spiralny.com</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Paste this into a Custom HTML block where the form should go. The frame grows with the form, so it never scrolls on its own. It only works on spiralny.com.
          </p>
          <CopyBox text={snippet} label="Embed code" />
        </section>
      ) : null}

      {tab === "sent" && (
      <section role="tabpanel" id={panelId(base, "sent")} aria-labelledby={tabId(base, "sent")} className="flex flex-col gap-3">
        <h2 className="sr-only">What was sent</h2>
        {entries.length === 0 ? (
          <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-2xl border bg-card">
            {entries.map((e) => (
              <li key={e.id} className="p-3 text-sm sm:p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  {e.personId ? (
                    <a href={`/leads/${e.personId}`} className="font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                      {e.personName ?? "Someone"}
                    </a>
                  ) : (
                    <span className="font-semibold">Someone (lead removed)</span>
                  )}
                  <span className="text-xs text-muted-foreground">{e.label}</span>
                </div>
                {e.smsConsent !== null && <p className={hint}>{e.smsConsent ? "Agreed to texts." : "Didn't agree to texts."}</p>}
                <details className="mt-1">
                  <summary className="inline-flex min-h-6 cursor-pointer items-center text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                    Their answers
                  </summary>
                  <dl className="mt-1 grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
                    {e.answers.map((a) => (
                      <div key={a.key} className="contents">
                        <dt className="text-muted-foreground">{a.label}</dt>
                        <dd className="break-words whitespace-pre-wrap">{a.file ? a.file.name : a.value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}
    </div>
  );
}

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39).trimEnd()}…` : s);

/**
 * One part of the form, drawn like a Settings panel: a surface with its name (and a line) over the
 * fields. `flush`: the children bring their own rows (the questions' list), edge to edge.
 */
function Part({ title, note, flush = false, children }: { title: string; note?: string; flush?: boolean; children: React.ReactNode }) {
  const id = `part-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="min-w-0 rounded-2xl border bg-card">
      <header className="border-b px-5 py-4">
        <h2 id={id} className="font-bold">
          {title}
        </h2>
        {note && <p className={cn(hint, "mt-0.5 max-w-xl")}>{note}</p>}
      </header>
      <div className={flush ? undefined : "flex flex-col gap-3 px-5 py-4"}>{children}</div>
    </section>
  );
}

function Text({
  id,
  label,
  value,
  onChange,
  max,
  long,
  optional,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  long?: boolean;
  optional?: boolean;
  placeholder?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={fieldLabel}>
        {label}
        {optional && <span className="font-normal text-muted-foreground"> (optional)</span>}
      </label>
      {long ? (
        <Textarea id={id} value={value} maxLength={max} rows={3} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      ) : (
        <Input id={id} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      )}
    </div>
  );
}

function IconButton({ label, onClick, disabled, pressed, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40",
        pressed && "bg-muted text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function FieldEditor({ field: f, onChange }: { field: Field; onChange: (patch: Partial<Field>) => void }) {
  const id = `edit-${f.key}`;
  const targets = FIELD_TARGETS.filter((t) => f.type !== "password" && targetFits(f.type, t.key));
  return (
    // The open question's settings, set off by a hairline and an indent (never a box inside the panel).
    <div className="mt-3 flex flex-col gap-3 border-l-2 border-border pl-4">
      <Text id={`${id}-label`} label={f.type === "sms_consent" ? "Consent wording" : "Question"} value={f.label} onChange={(v) => onChange({ label: v })} max={300} long={f.type === "sms_consent" || f.label.length > 60} />
      {f.type === "sms_consent" && <p className={hint}>Twilio asks that it names SPiRALNY, says what you&apos;ll text, and includes “Reply STOP to unsubscribe” and “HELP for help”.</p>}
      <Text id={`${id}-help`} label="A hint under it" value={f.help ?? ""} onChange={(v) => onChange({ help: v || undefined })} max={300} optional />
      {f.type === "select" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-options`} className={fieldLabel}>
            Choices, one per line
          </label>
          <Textarea
            id={`${id}-options`}
            rows={4}
            value={(f.options ?? []).join("\n")}
            onChange={(e) =>
              onChange({
                options: e.target.value
                  .split("\n")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      )}
      {f.type !== "sms_consent" && (
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" checked={f.required} onChange={(e) => onChange({ required: e.target.checked })} className="size-4 accent-[var(--primary)]" />
          People must answer it
        </label>
      )}
      {targets.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-target`} className={fieldLabel}>
            Fills on the lead&apos;s record
          </label>
          <select
            id={`${id}-target`}
            value={f.target ?? ""}
            onChange={(e) => onChange({ target: (e.target.value || undefined) as Field["target"] })}
            className="h-9 rounded-md border border-input bg-card px-3 text-sm sm:max-w-xs"
          >
            <option value="">Nothing (kept with the answers)</option>
            {targets.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

function CopyBox({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <Textarea readOnly aria-label={label} value={text} rows={4} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            toast.error("Couldn't copy: select the code and copy it instead.");
          }
        }}
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
        {copied ? "Copied" : "Copy the code"}
      </Button>
    </div>
  );
}
