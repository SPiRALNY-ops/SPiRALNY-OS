"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveMyProfile } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MyProfile } from "@/lib/messaging/admin";
import { formatE164 } from "@/lib/phone";
import { Panel, PANELS, SaveBar, Section, SettingRow } from "./section";

/** Each person's own: the cell that gets a text when a lead texts or calls, and their email signature. */
export function ProfileSection({ profile, email }: { profile: MyProfile; email: string }) {
  const [cell, setCell] = useState(profile.cellPhone ? formatE164(profile.cellPhone) : "");
  const [alerts, setAlerts] = useState(profile.textAlerts);
  const [signature, setSignature] = useState(profile.emailSignature ?? "");
  const { pending, run } = useLeadAction();
  const dirty =
    cell !== (profile.cellPhone ? formatE164(profile.cellPhone) : "") || alerts !== profile.textAlerts || signature !== (profile.emailSignature ?? "");
  return (
    <Section id="me" title="Alerts and signature" intro={<>Just for you ({email}). The rest of the team set their own.</>}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() => saveMyProfile({ cellPhone: cell, textAlerts: alerts, emailSignature: signature }), { onOk: () => toast.success("Saved") });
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
        <SaveBar dirty={dirty} pending={pending} />
      </form>
    </Section>
  );
}
