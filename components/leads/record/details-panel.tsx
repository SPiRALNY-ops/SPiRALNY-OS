"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { assignLead, updateField } from "@/app/(os)/leads/actions";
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
  type Person,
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
  team,
  viewerId,
  reach,
  fields = [],
}: {
  rec: LeadRecord;
  team: Person[];
  viewerId: string;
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
    <section
      aria-labelledby={`details-${c.id}`}
      className="flex flex-col gap-2"
    >
      <h3 id={`details-${c.id}`} className="text-base font-bold">
        Details
      </h3>
      {problem && (
        <p role="alert" className="text-sm text-bad">
          {problem.error}{" "}
          {problem.id && (
            <Link
              href={`/leads/${problem.id}`}
              scroll={false}
              className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4"
            >
              Open them
            </Link>
          )}
        </p>
      )}
      <dl className="divide-y rounded-xl border bg-card">
        <Editable
          id={c.id}
          field="full_name"
          label="Name"
          value={c.name === "No name yet" ? "" : c.name}
          onProblem={setProblem}
        />
        <Editable
          id={c.id}
          field="email"
          label="Email"
          value={c.email ?? ""}
          type="email"
          onProblem={setProblem}
          show={(v) => (
            <a
              href={`mailto:${v}`}
              className="break-all underline-offset-4 hover:underline"
            >
              {v}
            </a>
          )}
        />
        <Editable
          id={c.id}
          field="phone"
          label="Phone"
          value={c.phone ?? ""}
          type="tel"
          onProblem={setProblem}
          show={(v) => (
            <a
              href={`tel:${v.length === 10 ? `+1${v}` : v}`}
              className="underline-offset-4 hover:underline"
            >
              {formatPhone(v)}
            </a>
          )}
        />
        <Editable
          id={c.id}
          field="license_number"
          label="License number"
          value={rec.licenseNumber ?? ""}
          onProblem={setProblem}
        />
        <Editable
          id={c.id}
          field="plan"
          label="Plan"
          value={c.plan ?? ""}
          onProblem={setProblem}
        />
        <Editable
          id={c.id}
          field="state"
          label="State"
          value={c.state ?? ""}
          onProblem={setProblem}
        />
        <Editable
          id={c.id}
          field="source"
          label="Source"
          value={c.source}
          onProblem={setProblem}
          show={(v) => (
            <>
              {sourceLabel(v)}
              {rec.sourceDetail && (
                <span className="text-muted-foreground">
                  {" "}
                  ({rec.sourceDetail})
                </span>
              )}
            </>
          )}
        />
        <AssignRow
          id={c.id}
          assigned={c.assigned}
          team={team}
          viewerId={viewerId}
        />
        <Row label="First contact">
          {rec.firstContactedLabel ?? (
            <span className="text-muted-foreground">Not yet</span>
          )}
        </Row>
        {reach && c.email && <OptOutRow id={c.id} channel="email" info={reach.email} />}
        {reach && c.phone && <OptOutRow id={c.id} channel="sms" info={reach.sms} />}
        {filled.map((f) => (
          <CustomFieldRow key={f.key} id={c.id} field={f} />
        ))}
        {showEmpty &&
          empty.map((f) => (
            <CustomFieldRow key={f.key} id={c.id} field={f} />
          ))}
      </dl>
      {empty.length > 0 && (
        <button
          type="button"
          aria-expanded={showEmpty}
          onClick={() => setShowEmpty((v) => !v)}
          className="inline-flex min-h-6 items-center self-start text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {showEmpty
            ? "Hide empty fields"
            : `Show ${empty.length} empty ${empty.length === 1 ? "field" : "fields"}`}
        </button>
      )}
    </section>
  );
}

/** A label and its value (a definition list holds only these pairs; the edit button sits with the value). */
export function Row({
  label,
  children,
  action,
}: {
  label: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-2.5 text-sm">
      <dt className="w-28 shrink-0 pt-px text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-start gap-2">
        <span className="min-w-0 flex-1 break-words">{children}</span>
        {action}
      </dd>
    </div>
  );
}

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
      className="-my-1 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
          <span className="text-muted-foreground">Not known yet</span>
        )}
      </Row>
    );
  }
  return (
    <div className="px-3 py-2.5">
      <dt className="sr-only">{label}</dt>
      <dd>
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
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
          <label
            htmlFor={inputId}
            className="w-28 shrink-0 text-sm text-muted-foreground"
          >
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

function AssignRow({
  id,
  assigned,
  team,
  viewerId,
}: {
  id: string;
  assigned: Person | null;
  team: Person[];
  viewerId: string;
}) {
  const { pending, run } = useLeadAction();
  const inputId = `assigned-${id}`;
  return (
    <div className="flex items-center gap-3 px-3 py-2 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">
        <label htmlFor={inputId}>Assigned to</label>
      </dt>
      <dd className="min-w-0 flex-1">
        <select
          id={inputId}
          value={assigned?.id ?? ""}
          disabled={pending}
          onChange={(e) =>
            run(() => assignLead({ id, userId: e.target.value }))
          }
          className={selectClass}
        >
          <option value="">Nobody yet</option>
          {/* Someone who no longer has a login keeps showing until it's changed. */}
          {assigned && !team.some((t) => t.id === assigned.id) && (
            <option value={assigned.id}>{assigned.name}</option>
          )}
          {team.map((t) => (
            <option key={t.id} value={t.id}>
              {t.id === viewerId ? `${t.name} (you)` : t.name}
            </option>
          ))}
        </select>
      </dd>
    </div>
  );
}

/**
 * Whether they get emails (or texts), and the switch to change it by hand. Someone who replied
 * STOP can only turn texts back on themselves, by texting START.
 */
function OptOutRow({ id, channel, info }: { id: string; channel: "email" | "sms"; info: ChannelInfo }) {
  const { pending, run } = useLeadAction();
  const what = channel === "email" ? "emails" : "texts";
  const out = info.optedOut;
  const set = (optedOut: boolean) => run(() => setLeadOptOut({ id, channel, optedOut }));
  return (
    <Row
      label={channel === "email" ? "Emails" : "Texts"}
      action={
        out?.reason === "stop" ? null : (
          <button
            type="button"
            disabled={pending}
            onClick={() => set(!out)}
            className="inline-flex min-h-6 items-center shrink-0 text-xs font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
          >
            {out ? `Allow ${what} again` : `Stop ${what}`}
          </button>
        )
      }
    >
      {out ? (
        <span>
          Stopped {out.since === "Today" || out.since === "Yesterday" ? out.since.toLowerCase() : `on ${out.since}`}
          <span className="text-muted-foreground"> ({out.label})</span>
        </span>
      ) : (
        <span className="text-muted-foreground">They can get {what}</span>
      )}
    </Row>
  );
}
