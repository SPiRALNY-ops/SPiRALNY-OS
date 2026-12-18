"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { updateField } from "@/app/(os)/leads/actions";
import { setLeadOptOut } from "@/app/(os)/leads/message-actions";
import type { ChannelInfo } from "@/lib/messaging/view";
import type { LeadField } from "@/lib/leads/custom-fields";
import { CustomFieldRow } from "./custom-field-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPhone, unshout } from "@/lib/leads/format";
import {
  LEAD_SOURCES,
  PLAN_LABELS,
  PLANS,
  sourceLabel,
  STATE_LABELS,
  STATES,
  type EditableField,
  type LeadRecord,
} from "@/lib/leads/types";
import { selectClass } from "../add-lead-dialog";
import { useLeadAction } from "../use-lead-action";
import { cn } from "@/lib/utils";
import { useInlineEdit } from "./inline-edit";

type Choice = { value: string; label: string };
const choices: Partial<Record<EditableField, Choice[]>> = {
  plan: [
    { value: "", label: "Not known yet" },
    ...PLANS.map((p) => ({ value: p, label: PLAN_LABELS[p] })),
  ],
  state: [
    { value: "", label: "Not known yet" },
    ...STATES.map((s) => ({ value: s, label: STATE_LABELS[s] })),
  ],
  source: LEAD_SOURCES.map((s) => ({ value: s.key, label: s.label })),
};

/** Contact details and what we know about them. Each line edits in place and saves on its own. */
export function DetailsPanel({
  rec,
  reach,
  fields = [],
  canLift = false,
}: {
  rec: LeadRecord;
  /** Marcel or OpsLabs: may let someone who opted out get emails or texts again. */
  canLift?: boolean;
  /** Whether they may get emails and texts (from the conversation). */
  reach?: { email: ChannelInfo; sms: ChannelInfo };
  /** The custom fields defined in Settings, with this lead's values. */
  fields?: LeadField[];
}) {
  const c = rec.card;
  // Fields with nothing in them wait behind "Show empty fields", so what's known reads at a glance.
  const [showEmpty, setShowEmpty] = useState(false);
  const filled = fields.filter((f) => f.value);
  const empty = fields.filter((f) => !f.value);
  return (
    <div className="@container flex flex-col divide-y">
      <Group title="Contact" id={`contact-${c.id}`}>
        {/* The name as kept, never the shown one (an email standing in for it, or capitals made calm). */}
        <Editable id={c.id} field="full_name" label="Name" value={rec.fullName ?? ""} show={(v) => atBreak(unshout(v))} />
        <Editable
          id={c.id}
          field="email"
          label="Email"
          value={c.email ?? ""}
          type="email"
          show={(v) => (
            <a href={`mailto:${v}`} className="underline-offset-4 hover:underline">
              {atBreak(v)}
            </a>
          )}
        />
        <Editable
          id={c.id}
          field="phone"
          label="Phone"
          value={c.phone ?? ""}
          type="tel"
          show={(v) => (
            <a href={`tel:${v.length === 10 ? `+1${v}` : v}`} className="underline-offset-4 hover:underline">
              {formatPhone(v)}
            </a>
          )}
        />
        {reach && c.email && <OptOutRow id={c.id} channel="email" info={reach.email} canLift={canLift} />}
        {reach && c.phone && <OptOutRow id={c.id} channel="sms" info={reach.sms} canLift={canLift} />}
      </Group>
      <Group title="Details" id={`details-${c.id}`}>
        <Editable id={c.id} field="plan" label="Plan" value={c.plan ?? ""} />
        <Editable id={c.id} field="state" label="State" value={c.state ?? ""} />
        <Editable id={c.id} field="license_number" label="License" value={rec.licenseNumber ?? ""} />
        <Editable
          id={c.id}
          field="source"
          label="Source"
          value={c.source}
          show={(v) => (
            <>
              {sourceLabel(v)}
              {rec.sourceDetail && <span className="text-muted-foreground"> ({rec.sourceDetail})</span>}
            </>
          )}
        />
        {/* Past New with none on record (an agent brought over from HighLevel): it happened, just not here. */}
        <Row label="First contact">{rec.firstContactedLabel ?? <span className="text-muted-foreground">{c.stage === "new" ? "Not yet" : "Not recorded"}</span>}</Row>
      </Group>
      {fields.length > 0 && (
        <Group title="Lead fields" id={`fields-${c.id}`}>
          {filled.map((f) => (
            <CustomFieldRow key={f.key} id={c.id} field={f} />
          ))}
          {showEmpty && empty.map((f) => <CustomFieldRow key={f.key} id={c.id} field={f} />)}
          {empty.length > 0 && (
            <div className="px-4 pt-1 pb-3">
              <dt className="sr-only">More fields</dt>
              <dd>
                <button
                  type="button"
                  aria-expanded={showEmpty}
                  onClick={() => setShowEmpty((v) => !v)}
                  className="inline-flex min-h-6 items-center text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {showEmpty ? "Hide empty fields" : `Show ${empty.length} empty ${empty.length === 1 ? "field" : "fields"}`}
                </button>
              </dd>
            </div>
          )}
        </Group>
      )}
    </div>
  );
}

/** A titled group of label/value rows in the About column. */
function Group({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="py-2">
      <h3 id={id} className="px-4 pt-2 pb-1 text-sm font-semibold">
        {title}
      </h3>
      <dl className="flex flex-col">{children}</dl>
    </section>
  );
}

/**
 * A label beside its value when the column has room (over it when narrow); a definition list holds
 * only these pairs. The pencil (`edit`) takes no room from the value with a mouse: it appears over
 * the row's right edge on hover or focus. On a touch screen it sits beside the value.
 */
export function Row({ label, children, action, edit }: { label: string; children: React.ReactNode; action?: React.ReactNode; edit?: React.ReactNode }) {
  return (
    <div className="group relative grid items-start px-4 py-1 @[16rem]:grid-cols-[4.5rem_minmax(0,1fr)] @[16rem]:gap-3 @[22rem]:grid-cols-[7rem_minmax(0,1fr)]">
      <dt className="pt-1 text-[13px] leading-5 text-muted-foreground">{label}</dt>
      <dd className="flex min-h-7 items-start gap-2 text-sm">
        {/* While the pencil shows (hovered or focused), the value makes room for it: no letter under its disc. */}
        <span className={cn("min-w-0 flex-1 pt-1 leading-5 break-words", edit && "[@media(hover:hover)]:group-focus-within:pr-7 [@media(hover:hover)]:group-hover:pr-7")}>
          {children}
        </span>
        {action}
        {edit && (
          // With a mouse the pencil floats over the row's edge (values keep their width at rest); its
          // disc is drawn only while the row is hovered or focused.
          <span className="shrink-0 transition-opacity [@media(hover:hover)]:absolute [@media(hover:hover)]:top-1 [@media(hover:hover)]:right-2 [@media(hover:hover)]:rounded-full [@media(hover:hover)]:bg-card [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
            {edit}
          </span>
        )}
      </dd>
    </div>
  );
}

/**
 * A long address (or a name that is one) breaks before the "@", or after a dot, dash or underscore
 * before it, rather than mid-word; the domain stays whole ("@gmail.com", never "@gmail." / "com").
 * Only a part longer than the whole line is cut where it must be.
 */
function atBreak(v: string): React.ReactNode {
  if (!/[@._-]/.test(v)) return v;
  const at = v.indexOf("@");
  const local = at < 0 ? v : v.slice(0, at);
  const parts = [...local.split(/(?<=[._-])/), ...(at < 0 ? [] : [v.slice(at)])].filter(Boolean);
  return (
    <span className="[overflow-wrap:anywhere]">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <wbr />}
          {p}
        </span>
      ))}
    </span>
  );
}

/** A value nobody has filled in yet: a quiet dash (said in words to a screen reader). */
export const NotKnown = () => (
  <span className="text-muted-foreground">
    <span aria-hidden>—</span>
    <span className="sr-only">Not known yet</span>
  </span>
);

export function EditButton({ label, onClick, ref }: { label: string; onClick: () => void; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={`Edit ${label.toLowerCase()}`}
      onClick={onClick}
      className="-my-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-[color,background-color,opacity] hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
    >
      <Pencil aria-hidden className="size-3.5" />
    </button>
  );
}

function Editable({
  id,
  field,
  label,
  value,
  type = "text",
  show,
}: {
  id: string;
  field: EditableField;
  label: string;
  value: string;
  type?: "text" | "email" | "tel";
  show?: (v: string) => React.ReactNode;
}) {
  const { editing, open, close, saving, formProps, triggerRef } = useInlineEdit(`${id}:${field}`);
  const { pending, run } = useLeadAction();
  // Said under the field itself, in words (what was typed stays, to be put right).
  const [problem, setProblem] = useState<{ error: string; id?: string } | null>(null);
  const options = choices[field];
  // The pencil opens the list itself: one click to choose, not two (where the browser allows it).
  const picker = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!editing) return;
    try {
      picker.current?.showPicker?.();
    } catch {
      // Not allowed without a fresh click: the focus on the list is enough.
    }
  }, [editing]);
  const inputId = `${field}-${id}`;
  const problemId = `${inputId}-problem`;
  const shown = options ? options.find((o) => o.value === value)?.label : value;
  const save = (next: unknown) => {
    setProblem(null);
    run(() => updateField({ id, field, value: next }), {
      onOk: () => {
        close(false);
        // A choice from a list saves as it's picked, so it can be taken back.
        if (options && String(next) !== value)
          toast.success(`${label}: ${options.find((o) => o.value === next)?.label ?? next}`, {
            action: { label: "Undo", onClick: () => run(() => updateField({ id, field, value })) },
          });
      },
      onError: (r) => setProblem({ error: r.error, id: r.code === "exists" ? r.id : undefined }),
    });
  };

  if (!editing) {
    return (
      <Row label={label} edit={<EditButton ref={triggerRef} label={label} onClick={() => (setProblem(null), open())} />}>
        {value ? (
          show ? (
            show(value)
          ) : (
            shown
          )
        ) : (
          <NotKnown />
        )}
      </Row>
    );
  }
  return (
    <div className="px-4 py-2.5">
      <dt className="sr-only">{label}</dt>
      <dd>
        <form
          {...formProps}
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(new FormData(e.currentTarget).get("value"));
          }}
        >
          <label htmlFor={inputId} className="text-xs text-muted-foreground">
            {label}
          </label>
          {options ? (
            <select
              id={inputId}
              name="value"
              defaultValue={value}
              className={selectClass}
              autoFocus
              ref={picker}
              onChange={(e) => {
                saving();
                save(e.target.value);
              }}
            >
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <Input
              id={inputId}
              name="value"
              type={type}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? problemId : undefined}
              defaultValue={
                type === "tel" && value ? formatPhone(value) : value
              }
              autoFocus
              className="h-9"
            />
          )}
          {problem && (
            <p id={problemId} role="alert" className="text-sm text-bad">
              {problem.error}{" "}
              {problem.id && (
                <Link href={`/leads/${problem.id}`} className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4">
                  Open their lead
                </Link>
              )}
            </p>
          )}
          <div className="flex shrink-0 gap-2">
            {!options && (
              <Button type="submit" size="sm" disabled={pending}>
                Save
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => (setProblem(null), close())}>
              Cancel
            </Button>
          </div>
        </form>
      </dd>
    </div>
  );
}

/**
 * Whether they get emails (or texts), and the switch to change it by hand. Anyone may stop them;
 * only Marcel or OpsLabs may allow them again. Someone who replied STOP turns texts back on only by
 * texting START; someone who unsubscribed or reported spam is allowed again only once they've asked.
 */
function OptOutRow({ id, channel, info, canLift }: { id: string; channel: "email" | "sms"; info: ChannelInfo; canLift: boolean }) {
  const { pending, run } = useLeadAction();
  const [asking, setAsking] = useState(false);
  const what = channel === "email" ? "emails" : "texts";
  const out = info.optedOut;
  const theirChoice = out?.reason === "unsubscribed" || out?.reason === "complaint";
  const set = (optedOut: boolean, theyAsked = false) =>
    run(() => setLeadOptOut({ id, channel, optedOut, theyAsked }), { onOk: () => setAsking(false) });
  const link =
    "inline-flex min-h-6 items-center shrink-0 text-xs font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";
  return (
    <Row
      label={channel === "email" ? "Emails" : "Texts"}
      action={
        !out && (
          <button type="button" disabled={pending} onClick={() => set(true)} className={link}>
            Stop {what}
          </button>
        )
      }
    >
      {out ? (
        <>
          {/* The status, then (on its own line, so a narrow column doesn't squeeze it) the way back. */}
          <span className="block">
            Stopped {out.since === "Today" || out.since === "Yesterday" ? out.since.toLowerCase() : out.since.replace(/^[A-Z][a-z]{2}, /, "")}
            <span className="text-muted-foreground"> ({out.label})</span>
          </span>
          {out.reason !== "stop" && canLift && !asking && (
            <button type="button" disabled={pending} onClick={() => (theirChoice ? setAsking(true) : set(false))} className={cn(link, "mt-0.5")}>
              Allow {what} again
            </button>
          )}
          {asking && (
            <span role="group" aria-label={`Allow ${what} again`} className="mt-2 flex flex-col gap-2 rounded-lg border bg-muted/40 p-2.5 text-[13px]">
              <span>They {out.label} themselves. Allow {what} again only if they&apos;ve asked to hear from Spiral NY.</span>
              <span className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={pending} onClick={() => set(false, true)}>
                  They asked: allow {what}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setAsking(false)}>
                  Cancel
                </Button>
              </span>
            </span>
          )}
        </>
      ) : (
        <span className="text-muted-foreground">
          Allowed<span className="sr-only">: they can get {what}</span>
        </span>
      )}
    </Row>
  );
}
