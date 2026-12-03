"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { updateField } from "@/app/(os)/leads/actions";
import { setLeadOptOut } from "@/app/(os)/leads/message-actions";
import type { ChannelInfo } from "@/lib/messaging/view";
import type { LeadField } from "@/lib/leads/custom-fields";
import { CustomFieldRow } from "./custom-field-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPhone } from "@/lib/leads/format";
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
import { holdRefresh, useLeadAction } from "../use-lead-action";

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
  const [problem, setProblem] = useState<{ error: string; id?: string } | null>(
    null,
  );
  // Fields with nothing in them wait behind "Show empty fields", so what's known reads at a glance.
  const [showEmpty, setShowEmpty] = useState(false);
  const filled = fields.filter((f) => f.value);
  const empty = fields.filter((f) => !f.value);
  return (
    <div className="@container flex flex-col divide-y">
      {problem && (
        <p role="alert" className="px-4 py-3 text-sm text-bad">
          {problem.error}{" "}
          {problem.id && (
            <Link href={`/leads/${problem.id}`} className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4">
              Open them
            </Link>
          )}
        </p>
      )}
      <Group title="Contact" id={`contact-${c.id}`}>
        <Editable id={c.id} field="full_name" label="Name" value={c.name === "No name yet" ? "" : c.name} onProblem={setProblem} />
        <Editable
          id={c.id}
          field="email"
          label="Email"
          value={c.email ?? ""}
          type="email"
          onProblem={setProblem}
          show={(v) => {
            // A long address breaks before the "@" rather than mid-word.
            const at = v.lastIndexOf("@");
            return (
              <a href={`mailto:${v}`} className="underline-offset-4 [overflow-wrap:anywhere] hover:underline">
                {at > 0 ? (
                  <>
                    {v.slice(0, at)}
                    <wbr />
                    {v.slice(at)}
                  </>
                ) : (
                  v
                )}
              </a>
            );
          }}
        />
        <Editable
          id={c.id}
          field="phone"
          label="Phone"
          value={c.phone ?? ""}
          type="tel"
          onProblem={setProblem}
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
        <Editable id={c.id} field="plan" label="Plan" value={c.plan ?? ""} onProblem={setProblem} />
        <Editable id={c.id} field="state" label="State" value={c.state ?? ""} onProblem={setProblem} />
        <Editable id={c.id} field="license_number" label="License number" value={rec.licenseNumber ?? ""} onProblem={setProblem} />
        <Editable
          id={c.id}
          field="source"
          label="Source"
          value={c.source}
          onProblem={setProblem}
          show={(v) => (
            <>
              {sourceLabel(v)}
              {rec.sourceDetail && <span className="text-muted-foreground"> ({rec.sourceDetail})</span>}
            </>
          )}
        />
        <Row label="First contact">{rec.firstContactedLabel ?? <span className="text-muted-foreground">Not yet</span>}</Row>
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
 * only these pairs, and the edit button sits with the value.
 */
export function Row({ label, children, action }: { label: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="group grid items-start px-4 py-1 @[16rem]:grid-cols-[5.5rem_minmax(0,1fr)] @[16rem]:gap-3 @[22rem]:grid-cols-[7rem_minmax(0,1fr)]">
      <dt className="pt-1 text-[13px] leading-5 text-muted-foreground">{label}</dt>
      <dd className="flex min-h-7 items-start gap-2 text-sm">
        <span className="min-w-0 flex-1 pt-1 leading-5 break-words">{children}</span>
        {action}
      </dd>
    </div>
  );
}

/** A value nobody has filled in yet: a quiet dash (said in words to a screen reader). */
export const NotKnown = () => (
  <span className="text-muted-foreground">
    <span aria-hidden>—</span>
    <span className="sr-only">Not known yet</span>
  </span>
);

export function EditButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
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
  onProblem,
}: {
  id: string;
  field: EditableField;
  label: string;
  value: string;
  type?: "text" | "email" | "tel";
  show?: (v: string) => React.ReactNode;
  onProblem: (p: { error: string; id?: string } | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { pending, run } = useLeadAction();
  useEffect(() => (editing ? holdRefresh() : undefined), [editing]);
  const options = choices[field];
  const inputId = `${field}-${id}`;
  const shown = options ? options.find((o) => o.value === value)?.label : value;

  if (!editing) {
    return (
      <Row
        label={label}
        action={<EditButton label={label} onClick={() => setEditing(true)} />}
      >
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
          className="flex flex-col gap-2"
          action={(form) => {
            onProblem(null);
            run(() => updateField({ id, field, value: form.get("value") }), {
              onOk: () => setEditing(false),
              onError: (r) =>
                onProblem({
                  error: r.error,
                  id: r.code === "exists" ? r.id : undefined,
                }),
            });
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
              defaultValue={
                type === "tel" && value ? formatPhone(value) : value
              }
              autoFocus
              className="h-9"
            />
          )}
          <div className="flex shrink-0 gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditing(false)}
            >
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
        !out ? (
          <button type="button" disabled={pending} onClick={() => set(true)} className={link}>
            Stop {what}
          </button>
        ) : out.reason === "stop" || !canLift || asking ? null : (
          <button type="button" disabled={pending} onClick={() => (theirChoice ? setAsking(true) : set(false))} className={link}>
            Allow {what} again
          </button>
        )
      }
    >
      {out ? (
        <>
          <span>
            Stopped {out.since === "Today" || out.since === "Yesterday" ? out.since.toLowerCase() : `on ${out.since}`}
            <span className="text-muted-foreground"> ({out.label})</span>
          </span>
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
