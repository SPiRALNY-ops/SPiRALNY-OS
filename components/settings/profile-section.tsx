"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveMyProfile } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MyProfile } from "@/lib/messaging/admin";
import { formatE164 } from "@/lib/phone";
import { fieldLabel, hint, Section } from "./section";

/** Each person's own: the cell that gets a text when a lead texts or calls, and their email signature. */
export function ProfileSection({ profile, email }: { profile: MyProfile; email: string }) {
  const [cell, setCell] = useState(profile.cellPhone ? formatE164(profile.cellPhone) : "");
  const [alerts, setAlerts] = useState(profile.textAlerts);
  const [signature, setSignature] = useState(profile.emailSignature ?? "");
  const { pending, run } = useLeadAction();
  const dirty =
    cell !== (profile.cellPhone ? formatE164(profile.cellPhone) : "") || alerts !== profile.textAlerts || signature !== (profile.emailSignature ?? "");
  return (
    <Section id="me" title="Your alerts and signature" intro={<>Just for you ({email}). The rest of the team set their own.</>}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() => saveMyProfile({ cellPhone: cell, textAlerts: alerts, emailSignature: signature }), { onOk: () => toast.success("Saved") });
        }}
        className="flex flex-col gap-5 rounded-2xl border bg-card p-4 sm:p-5"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="my-cell" className={fieldLabel}>
              Your cell
            </label>
            <Input id="my-cell" type="tel" autoComplete="tel" value={cell} onChange={(e) => setCell(e.target.value)} placeholder="(917) 555-0100" className="h-9 max-w-56" />
            <label className="mt-1 flex items-start gap-2.5 text-sm">
              <input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
              <span>
                Text me when a lead texts in
                <span className={`block ${hint}`}>Only for leads assigned to you, or nobody yet. At most one text per lead every 10 minutes.</span>
              </span>
            </label>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="my-signature" className={fieldLabel}>
              Email signature
            </label>
            <Textarea id="my-signature" value={signature} onChange={(e) => setSignature(e.target.value)} rows={4} maxLength={2000} placeholder={"Marcel Bellucci\nSpiral NY Real Estate\n(646) 551-0590"} />
            <p className={hint}>Added under every email you write from Spiral OS.</p>
          </div>
        </div>
        <Button type="submit" disabled={pending || !dirty} className="self-start">
          {dirty ? "Save changes" : "Saved"}
        </Button>
      </form>
    </Section>
  );
}
