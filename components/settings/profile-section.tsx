"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveMyProfile } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { LeaveDialog, useUnsavedChanges } from "@/components/shell/unsaved-changes";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MyProfile } from "@/lib/messaging/admin";
import { formatE164 } from "@/lib/phone";
import { Panel, PANELS, SaveBar, Section, SettingRow } from "./section";

/** Each person's own: the cell that gets a text when a lead texts or calls, and their email signature. */
export function ProfileSection({ profile, email }: { profile: MyProfile; email: string }) {
  const savedCell = profile.cellPhone ? formatE164(profile.cellPhone) : "";
  const [cell, setCell] = useState(savedCell);
  const [alerts, setAlerts] = useState(profile.textAlerts);
  const [signature, setSignature] = useState(profile.emailSignature ?? "");
  const { pending, run } = useLeadAction();
  const saved = JSON.stringify([savedCell, profile.textAlerts, profile.emailSignature ?? ""]);
  const now = JSON.stringify([cell, alerts, signature]);
  // What was just saved counts as saved until the page's fresh copy arrives (so nothing asks in between).
  const [justSaved, setJustSaved] = useState<{ value: string; over: string } | null>(null);
  const dirty = now !== saved && !(justSaved?.value === now && justSaved.over === saved);
  const undo = () => {
    setCell(savedCell);
    setAlerts(profile.textAlerts);
    setSignature(profile.emailSignature ?? "");
  };
  // Once the page's fresh copy arrives after a save, the form takes it (the server may tidy what was typed: a
  // number written out, spaces trimmed), so a tidied value never reads as a change.
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    if (justSaved?.value === now) {
      undo();
      setJustSaved(null);
    }
  }
  // Leaving with changes not saved asks first (components/shell/unsaved-changes.tsx).
  const { leaving, leaveNow, stay } = useUnsavedChanges(dirty);
  const save = (then?: () => void) =>
    run(() => saveMyProfile({ cellPhone: cell, textAlerts: alerts, emailSignature: signature }), {
      onOk: () => {
        setJustSaved({ value: now, over: saved });
        toast.success("Saved");
        then?.();
      },
    });
  return (
    <Section id="me" title="Alerts and signature" intro={<>Just for you ({email}). The rest of the team set their own.</>}>
      <LeaveDialog
        leaving={leaving}
        busy={pending}
        description="Your changes to your alerts and signature aren't saved. Save them to keep them, or leave them behind."
        saveLabel="Save and leave"
        onSaveAndLeave={(go) => save(() => leaveNow(go))}
        onDiscardAndLeave={(go) => {
          undo(); // nothing unsaved now, so nothing asks again
          leaveNow(go);
        }}
        onStay={stay}
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col gap-4"
      >
        <div className={PANELS}>
          <Panel id="me-alerts" title="Text alerts" description="A text to your cell when a lead texts in.">
            <SettingRow label="Your cell" htmlFor="my-cell" description="Also the phone Spiral OS rings when you call a lead.">
              <Input id="my-cell" type="tel" autoComplete="tel" value={cell} onChange={(e) => setCell(e.target.value)} placeholder="Your cell number" className="h-9 max-w-64" />
            </SettingRow>
            <SettingRow label="When" description="Only for leads assigned to you, or nobody yet. At most one text per lead every 10 minutes.">
              <label className="flex min-h-9 items-center gap-2.5 text-sm">
                <input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} className="size-4 accent-[var(--primary)]" />
                Text me when a lead texts in
              </label>
              {/* A note, not an error: a new teammate simply hasn't added it yet. */}
              {alerts && !cell.trim() && (
                <p role="status" className="mt-1 text-[13px] text-muted-foreground">
                  They go to your cell once it&apos;s added.{" "}
                  <button
                    type="button"
                    onClick={() => document.getElementById("my-cell")?.focus()}
                    className="inline-flex min-h-6 items-center font-semibold text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    Add your cell
                  </button>
                </p>
              )}
            </SettingRow>
          </Panel>
          <Panel id="me-signature" title="Email signature" description="Added under every email you write from Spiral OS.">
            <div className="p-5">
              <label htmlFor="my-signature" className="sr-only">
                Email signature
              </label>
              <Textarea id="my-signature" value={signature} onChange={(e) => setSignature(e.target.value)} rows={4} maxLength={2000} placeholder={"Your name\nYour title\nYour phone"} />
            </div>
          </Panel>
        </div>
        <SaveBar dirty={dirty} pending={pending} onUndo={undo} />
      </form>
    </Section>
  );
}
