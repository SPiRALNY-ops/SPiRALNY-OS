"use client";

import { useState } from "react";
import { toast } from "sonner";
import { saveCalls } from "@/app/(os)/settings/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { CircleCheck, CircleDashed } from "lucide-react";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { Textarea } from "@/components/ui/textarea";
import type { HiddenCall } from "@/lib/calls/store";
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
  hidden,
}: {
  calls: Calls;
  people: Ringable[];
  canEdit: boolean;
  status: { ready: boolean; number: string | null; webhook: string | null };
  /** Calls no lead belongs to (hidden and toll-free numbers), newest first, with when in words. */
  hidden: (HiddenCall & { when: string })[];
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
              <select id="ring-seconds" value={v.ringSeconds} onChange={(e) => set({ ringSeconds: Number(e.target.value) })} className={cn(selectClass, "max-w-sm")}>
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
      {hidden.length > 0 && <CallsWithoutALead calls={hidden} />}
    </Section>
  );
}

/** Hidden and toll-free callers never become leads; their calls and voicemails are kept here. */
function CallsWithoutALead({ calls }: { calls: (HiddenCall & { when: string })[] }) {
  return (
    <Panel
      id="calls-without-a-lead"
      title="Calls without a lead"
      description="Hidden and toll-free numbers never become leads. Their last 20 calls, with any voicemail they left."
    >
      {calls.map((c) => (
        <div key={c.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold">{c.from}</p>
            <p className="text-sm text-muted-foreground">{callWords(c)}</p>
          </div>
          {c.voicemail && (
            <audio
              controls
              preload="none"
              src={`/api/leads/messages/${c.id}/attachments/${c.voicemail.id}`}
              aria-label={`Voicemail from ${c.from}, ${c.when}`}
              className="h-10 w-full shrink-0 sm:w-72"
            />
          )}
        </div>
      ))}
    </Panel>
  );
}

const callWords = (c: HiddenCall & { when: string }) => {
  const secs = c.seconds;
  // "Today, 3:12 PM" reads as "today, 3:12 PM" inside a sentence.
  const when = /^(Today|Yesterday)\b/.test(c.when) ? c.when.charAt(0).toLowerCase() + c.when.slice(1) : c.when;
  if (c.result === "answered") return `Answered ${when}${secs ? ` (${secs < 60 ? `${secs} s` : `${Math.round(secs / 60)} min`})` : ""}`;
  if (c.result === "voicemail") return `Left a voicemail ${when}`;
  return `Missed ${when}`;
};

function Words({ id, label, value, onChange, max }: { id: string; label: string; value: string; onChange: (v: string) => void; max: number }) {
  return (
    <SettingRow label={label} htmlFor={id}>
      <Textarea id={id} value={value} maxLength={max} rows={2} onChange={(e) => onChange(e.target.value)} />
    </SettingRow>
  );
}
