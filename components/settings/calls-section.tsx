"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveCalls } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { MessagingSettings } from "@/lib/messaging/settings";
import { cn } from "@/lib/utils";
import { fieldLabel, hint, Section } from "./section";

type Calls = MessagingSettings["calls"];
export type Ringable = { id: string; name: string; cell: string | null };

/**
 * Settings → Calls: who a call to Spiral NY's number rings, for how long, and the words callers
 * and called leads hear (the recording notice, the voicemail greeting; Marcel approves them).
 */
export function CallsSection({
  calls,
  people,
  canEdit,
  status,
}: {
  calls: Calls;
  people: Ringable[];
  canEdit: boolean;
  status: { ready: boolean; number: string | null; webhook: string | null };
}) {
  const [v, setV] = useState(calls);
  const { pending, run } = useLeadAction();
  const dirty = JSON.stringify(v) !== JSON.stringify(calls);
  const set = (patch: Partial<Calls>) => setV((x) => ({ ...x, ...patch }));
  const withCell = people.filter((p) => p.cell);

  return (
    <Section
      id="calls"
      title="Calls"
      intro="Who a call to Spiral NY's number rings, for how long, and what callers hear."
      info="Calls to Spiral NY's number ring the team's cells, and Call on a lead rings your cell first, then connects you from Spiral NY's number. Both sides are recorded and kept on the lead; a missed call leaves a voicemail and texts the team."
    >
      <p className={cn("rounded-xl border px-4 py-3 text-sm", !status.ready && "text-muted-foreground")}>
        {status.ready ? (
          <>
            Calls go through <strong className="font-semibold">{status.number}</strong>. In Twilio, its “A call comes in” webhook is{" "}
            <code className="break-all">{status.webhook}</code> (POST).
          </>
        ) : (
          "Calls aren't connected yet: they need Spiral NY's Twilio account (a paid one: a trial can't forward or record calls) and its number. Until then, Call opens your phone's own app."
        )}
      </p>
      <fieldset disabled={!canEdit || pending} className="flex flex-col gap-5 rounded-2xl border bg-card p-4 sm:p-5">
        <legend className="sr-only">Call settings</legend>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="ring-who" className={fieldLabel}>
            A call to Spiral NY rings
          </label>
          <select
            id="ring-who"
            value={v.ringUserId ?? ""}
            onChange={(e) => set({ ringUserId: e.target.value || null })}
            className="h-9 rounded-md border border-input bg-card px-3 text-sm sm:max-w-sm"
          >
            <option value="">Everyone with a cell, at once</option>
            {withCell.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <p className={hint}>
            A lead who&apos;s assigned to someone with a cell rings that person first.
            {people.length > withCell.length ? ` ${people.length - withCell.length} on the team have no cell in Spiral OS yet.` : ""}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="ring-seconds" className={fieldLabel}>
            Ring for
          </label>
          <select
            id="ring-seconds"
            value={v.ringSeconds}
            onChange={(e) => set({ ringSeconds: Number(e.target.value) })}
            className="h-9 rounded-md border border-input bg-card px-3 text-sm sm:max-w-xs"
          >
            {[15, 20, 25, 30, 40].map((s) => (
              <option key={s} value={s}>
                {s} seconds, then voicemail
              </option>
            ))}
          </select>
        </div>
        <Words id="notice-in" label="What callers hear first" value={v.recordingNotice} onChange={(t) => set({ recordingNotice: t })} max={300} />
        <Words id="notice-out" label="What a lead you call hears when they pick up" value={v.outboundNotice} onChange={(t) => set({ outboundNotice: t })} max={300} />
        <Words id="voicemail" label="Voicemail greeting" value={v.voicemailGreeting} onChange={(t) => set({ voicemailGreeting: t })} max={400} />
        <p className={hint}>Recording laws differ by state, and some ask everyone on the call to know it&apos;s recorded, so both notices say so.</p>
        {canEdit && (
          <div className="flex gap-2">
            <Button size="sm" disabled={!dirty || pending} onClick={() => run(() => saveCalls(v), { onOk: () => toast.success("Saved") })}>
              Save changes
            </Button>
            {dirty && (
              <Button size="sm" variant="outline" onClick={() => setV(calls)}>
                Undo changes
              </Button>
            )}
          </div>
        )}
      </fieldset>
    </Section>
  );
}

function Words({ id, label, value, onChange, max }: { id: string; label: string; value: string; onChange: (v: string) => void; max: number }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={fieldLabel}>
        {label}
      </label>
      <Textarea id={id} value={value} maxLength={max} rows={2} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
