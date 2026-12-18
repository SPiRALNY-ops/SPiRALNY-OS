"use client";

import { useRef, useState } from "react";
import { EyeOff, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { createLeadField, hideLeadField, showLeadField, updateLeadField } from "@/app/(os)/settings/actions";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FIELD_KINDS, type FieldDef, type FieldKind } from "@/lib/leads/custom-fields";
import { fieldLabel, hint, Panel, Section } from "./section";

const kindLabel = (k: FieldKind) => FIELD_KINDS.find((x) => x.key === k)!.label;
const toLines = (options: string[]) => options.join("\n");
const fromLines = (text: string) => text.split("\n").map((s) => s.trim()).filter(Boolean);

/** The extra details every lead record can hold (a bio, social links...), shown under Details on each lead. */
export function FieldsSection({ fields, canEdit }: { fields: FieldDef[]; canEdit: boolean }) {
  const active = fields.filter((f) => !f.archived);
  const hidden = fields.filter((f) => f.archived);
  const [adding, setAdding] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  const { pending, run } = useLeadAction();
  /** Added, Cancel or Escape: the focus goes back to "New field". */
  const stopAdding = () => {
    setAdding(false);
    requestAnimationFrame(() => newButton.current?.focus());
  };
  return (
    <Section
      id="fields"
      title="Lead fields"
      intro="Extra details each lead can hold, shown on every lead's page and filled in by hand or by imports."
      actions={
        canEdit &&
        !adding && (
          <Button ref={newButton} type="button" variant="outline" onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            New field
          </Button>
        )
      }
    >
      {canEdit && adding && <NewField onDone={stopAdding} />}
      {active.length === 0 ? (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">No extra fields yet.</p>
      ) : (
        <Panel>
          <ul className="divide-y">
            {active.map((f) => (
              <FieldRow key={f.key} field={f} canEdit={canEdit} />
            ))}
          </ul>
        </Panel>
      )}
      {hidden.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-muted-foreground">Hidden fields</h3>
          <ul className="divide-y rounded-2xl border border-dashed">
            {hidden.map((f) => (
              <li key={f.key} className="flex min-h-12 flex-wrap items-center gap-3 px-5 py-2 text-sm">
                <span className="min-w-0 flex-1 text-muted-foreground">
                  {f.label}, {kindLabel(f.kind).toLowerCase()}
                </span>
                {canEdit && (
                  <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => run(() => showLeadField({ key: f.key }), { onOk: () => toast(`“${f.label}” shows on leads again`) })}>
                    Show again
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function FieldRow({ field, canEdit }: { field: FieldDef; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(field.label);
  const [choices, setChoices] = useState(toLines(field.options));
  const editButton = useRef<HTMLButtonElement>(null);
  const { pending, run } = useLeadAction();
  // Saved, Cancel or Escape: the focus goes back to the pencil that opened it.
  const close = () => {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  };
  const cancel = () => {
    close();
    setLabel(field.label);
    setChoices(toLines(field.options));
  };
  if (editing) {
    return (
      <li className="px-5 py-3">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => updateLeadField({ key: field.key, label, options: fromLines(choices) }), { onOk: close });
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            e.preventDefault();
            cancel();
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className={fieldLabel}>Name</span>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} className="h-9 max-w-sm" autoFocus />
          </label>
          {field.kind === "select" && (
            <label className="flex flex-col gap-1.5">
              <span className={fieldLabel}>Choices, one per line</span>
              <Textarea value={choices} onChange={(e) => setChoices(e.target.value)} rows={4} className="max-w-sm" />
              <span className={hint}>A choice you remove stays on the leads that have it.</span>
            </label>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </form>
      </li>
    );
  }
  const about = `${kindLabel(field.kind)}${field.kind === "select" ? `: ${field.options.join(", ")}` : ""}${
    field.used !== undefined ? `, ${field.used === 0 ? "no leads have it" : field.used === 1 ? "1 lead has it" : `${field.used.toLocaleString("en-US")} leads have it`}` : ""
  }`;
  const codeName = /\b(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{4}$/i.test(field.label.trim());
  return (
    <li className="group/row grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-0.5 px-5 py-2 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]">
      <span className="min-w-0 truncate font-semibold" title={field.label}>
        {field.label}
      </span>
      <span className="min-w-0 text-[13px] text-muted-foreground max-md:col-start-1 max-md:row-start-2">
        <span className="block truncate" title={about}>
          {about}
        </span>
        {/* HighLevel's own code names ("Multi Line 5i5q"): worth a real name. On a line of its own, so it's never cut. */}
        {codeName && <span className="block text-foreground">HighLevel&apos;s code name? Worth renaming.</span>}
      </span>
      {canEdit && (
        <span className="flex items-center gap-1 text-muted-foreground max-md:col-start-2 max-md:row-span-2 max-md:row-start-1">
          <Button ref={editButton} type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${field.label}`} onClick={() => setEditing(true)}>
            <Pencil aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`Hide ${field.label} from leads`}
            disabled={pending}
            onClick={() => run(() => hideLeadField({ key: field.key }), { onOk: () => toast(`“${field.label}” is hidden. Its values are kept.`) })}
          >
            <EyeOff aria-hidden />
          </Button>
        </span>
      )}
    </li>
  );
}

function NewField({ onDone }: { onDone: () => void }) {
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<FieldKind>("text");
  const [choices, setChoices] = useState("");
  const { pending, run } = useLeadAction();
  return (
    <form
      aria-label="New field"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createLeadField({ label, kind, options: fromLines(choices) }), {
          onOk: () => {
            toast.success(`“${label.trim()}” added to every lead`);
            onDone();
          },
        });
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        onDone();
      }}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Name</span>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="Agent LinkedIn" className="h-9" autoFocus />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Kind</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as FieldKind)} className={selectClass}>
            {FIELD_KINDS.map((k) => (
              <option key={k.key} value={k.key}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {kind === "select" && (
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className={fieldLabel}>Choices, one per line</span>
            <Textarea value={choices} onChange={(e) => setChoices(e.target.value)} rows={4} placeholder={"Residential\nCommercial\nRentals"} className="max-w-sm" />
          </label>
        )}
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || !label.trim()}>
          Add field
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
