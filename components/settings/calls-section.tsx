"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveCalls } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { CircleCheck, CircleDashed } from "lucide-react";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { Textarea } from "@/components/ui/textarea";
import type { MessagingSettings } from "@/lib/messaging/settings";
import { cn } from "@/lib/utils";
import { Panel, PANELS, ROW, SaveBar, Section, SettingRow } from "./section";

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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() => saveCalls(v), { onOk: () => toast.success("Saved") });
        }}
        className="flex flex-col gap-6"
      >
        <Panel>
          <div className={ROW}>
            <p className="flex items-center gap-2 text-sm font-semibold">
              {status.ready ? <CircleCheck aria-hidden className="size-4 text-good" /> : <CircleDashed aria-hidden className="size-4 text-muted-foreground" />}
              Spiral NY&apos;s number
            </p>
            <p className="text-sm text-muted-foreground">
              {status.ready ? (
                <>
                  Calls go through <strong className="font-semibold text-foreground">{status.number}</strong>. In Twilio, its “A call comes in” webhook is{" "}
                  <code className="break-all text-foreground">{status.webhook}</code> (POST).
                </>
              ) : (
                "Not connected yet: calls need Spiral NY's Twilio account (a paid one: a trial can't forward or record calls) and its number. Until then, Call opens your phone's own app."
              )}
            </p>
          </div>
        </Panel>
        <fieldset disabled={!canEdit || pending} className={PANELS}>
          <legend className="sr-only">Call settings</legend>
          <Panel id="calls-ringing" title="Ringing">
            <SettingRow
              label="A call to Spiral NY rings"
              htmlFor="ring-who"
              description={
                <>
                  A lead assigned to someone with a cell rings that person first.
                  {people.length > withCell.length ? ` ${people.length - withCell.length} on the team have no cell in Spiral OS yet.` : ""}
                </>
              }
            >
              <select id="ring-who" value={v.ringUserId ?? ""} onChange={(e) => set({ ringUserId: e.target.value || null })} className={cn(selectClass, "max-w-sm")}>
                <option value="">Everyone with a cell, at once</option>
                {withCell.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </SettingRow>
            <SettingRow label="Ring for" htmlFor="ring-seconds">
              <select id="ring-seconds" value={v.ringSeconds} onChange={(e) => set({ ringSeconds: Number(e.target.value) })} className={cn(selectClass, "max-w-xs")}>
                {[15, 20, 25, 30, 40].map((s) => (
                  <option key={s} value={s}>
                    {s} seconds, then voicemail
                  </option>
                ))}
              </select>
            </SettingRow>
          </Panel>
          <Panel
            id="calls-words"
            title="What people hear"
            description="Recording laws differ by state, and some ask everyone on the call to know it's recorded, so both notices say so."
          >
            <Words id="notice-in" label="Callers, first" value={v.recordingNotice} onChange={(t) => set({ recordingNotice: t })} max={300} />
            <Words id="notice-out" label="A lead you call, when they pick up" value={v.outboundNotice} onChange={(t) => set({ outboundNotice: t })} max={300} />
            <Words id="voicemail" label="Voicemail greeting" value={v.voicemailGreeting} onChange={(t) => set({ voicemailGreeting: t })} max={400} />
          </Panel>
        </fieldset>
        {canEdit && <SaveBar dirty={dirty} pending={pending} onUndo={() => setV(calls)} />}
      </form>
    </Section>
  );
}

function Words({ id, label, value, onChange, max }: { id: string; label: string; value: string; onChange: (v: string) => void; max: number }) {
  return (
    <SettingRow label={label} htmlFor={id}>
      <Textarea id={id} value={value} maxLength={max} rows={2} onChange={(e) => onChange(e.target.value)} />
    </SettingRow>
  );
}
