"use client";

import { useEffect, useState } from "react";
import { setLeadCustomField } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { LeadField } from "@/lib/leads/custom-fields";
import { selectClass } from "../add-lead-dialog";
import { holdRefresh, useLeadAction } from "../use-lead-action";
import { EditButton, Row } from "./details-panel";

function shown(f: LeadField): React.ReactNode {
  const v = f.value!;
  if (f.kind === "url") {
    return (
      <a href={v} target="_blank" rel="noopener noreferrer" className="break-all underline-offset-4 hover:underline">
        {v.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}
      </a>
    );
  }
  if (f.kind === "date") return new Date(`${v}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  if (f.kind === "number") return Number(v).toLocaleString("en-US");
  if (f.kind === "long_text") return <span className="whitespace-pre-wrap">{v}</span>;
  return v;
}

/** One custom field on a lead, edited in place like the other details (the input fits the field's kind). */
export function CustomFieldRow({ id, field }: { id: string; field: LeadField }) {
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { pending, run } = useLeadAction();
  useEffect(() => (editing ? holdRefresh() : undefined), [editing]);
  const inputId = `field-${field.key}-${id}`;

  if (!editing) {
    return (
      <Row label={field.label} action={<EditButton label={field.label} onClick={() => setEditing(true)} />}>
        {field.value ? shown(field) : <span className="text-muted-foreground">Not known yet</span>}
      </Row>
    );
  }
  return (
    <div className="px-3 py-2.5">
      <dt className="sr-only">{field.label}</dt>
      <dd>
        <form
          className="flex flex-col gap-2"
          action={(form) => {
            setProblem(null);
            run(() => setLeadCustomField({ id, key: field.key, value: String(form.get("value") ?? "") }), {
              onOk: () => setEditing(false),
              onError: (r) => setProblem(r.error),
            });
          }}
        >
          <label htmlFor={inputId} className="text-sm text-muted-foreground">
            {field.label}
          </label>
          {field.kind === "select" ? (
            <select id={inputId} name="value" defaultValue={field.value ?? ""} className={selectClass} autoFocus>
              <option value="">Not known yet</option>
              {/* A choice since removed in Settings keeps showing until it's changed. */}
              {field.value && !field.options.includes(field.value) && <option value={field.value}>{field.value}</option>}
              {field.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : field.kind === "long_text" ? (
            <Textarea id={inputId} name="value" defaultValue={field.value ?? ""} rows={4} maxLength={5000} autoFocus />
          ) : (
            <Input
              id={inputId}
              name="value"
              type={field.kind === "date" ? "date" : field.kind === "url" ? "url" : "text"}
              inputMode={field.kind === "number" ? "decimal" : undefined}
              defaultValue={field.value ?? ""}
              placeholder={field.kind === "url" ? "https://" : undefined}
              maxLength={field.kind === "text" ? 500 : undefined}
              autoFocus
              className="h-9"
            />
          )}
          {problem && (
            <p role="alert" className="text-sm text-bad">
              {problem}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              Save
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => (setEditing(false), setProblem(null))}>
              Cancel
            </Button>
          </div>
        </form>
      </dd>
    </div>
  );
}
