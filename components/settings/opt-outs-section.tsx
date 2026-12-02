"use client";

import { useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { addOptOut, removeOptOut } from "@/app/(os)/settings/actions";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { OptOutRow } from "@/lib/messaging/admin";
import { formatE164 } from "@/lib/phone";
import { Panel, Section } from "./section";

const CHANNEL: Record<OptOutRow["channel"], string> = { email: "Email", sms: "Texts", call: "Calls" };

/** Everyone who must not get email or texts: who, why, since when. Add one by hand; lift one (not a STOP). */
export function OptOutsSection({ data, q, canRemove }: { data: { rows: OptOutRow[]; total: number }; q: string; canRemove: boolean }) {
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [address, setAddress] = useState("");
  const { pending, run } = useLeadAction();
  const when = (at: string) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return (
    <Section
      id="opt-outs"
      title="Opt-outs"
      intro="Nothing is ever sent to these. People land here by replying STOP, unsubscribing, a bounced email, or by hand."
    >
      <Panel>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(() => addOptOut({ channel, address }), {
              onOk: () => {
                setAddress("");
                toast.success("Added. Nothing will be sent there.");
              },
            });
          }}
          className="flex flex-wrap items-end gap-3 px-5 py-4"
        >
          <p className="w-full text-sm font-semibold md:w-auto md:self-center md:pr-4">Add one by hand</p>
          <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
            Stop
            <select value={channel} onChange={(e) => setChannel(e.target.value as "email" | "sms")} className={`${selectClass} w-32 text-foreground`}>
              <option value="email">Email</option>
              <option value="sms">Texts</option>
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-[13px] text-muted-foreground md:max-w-md">
            To
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={channel === "email" ? "name@example.com" : "(917) 555-0100"}
              className="h-9 text-foreground"
            />
          </label>
          <Button type="submit" disabled={pending || !address.trim()}>
            Add
          </Button>
        </form>
      </Panel>

      <Panel
        id="opt-outs-list"
        title={q ? `${data.total.toLocaleString("en-US")} matching “${q}”` : data.total === 1 ? "1 on the list" : `${data.total.toLocaleString("en-US")} on the list`}
        description={data.total > data.rows.length ? `Showing the newest ${data.rows.length}.` : undefined}
        actions={
          <form action="/settings/opt-outs" className="relative w-72 max-w-full" role="search">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <label htmlFor="optq" className="sr-only">
              Search opt-outs
            </label>
            <input
              id="optq"
              name="optq"
              type="search"
              defaultValue={q}
              placeholder="Search an email or number"
              className="h-9 w-full rounded-full border border-input bg-card pr-3 pl-9 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:bg-input/30"
            />
          </form>
        }
      >
        {data.rows.length > 0 && (
          <ul>
            {data.rows.map((r) => (
              <li
                key={`${r.channel}:${r.address}`}
                className="grid items-center gap-x-6 gap-y-0.5 border-b px-5 py-2.5 text-sm last:border-b-0 sm:grid-cols-[4.5rem_minmax(0,1fr)_auto] lg:grid-cols-[4.5rem_minmax(0,1.3fr)_minmax(0,1fr)_7.5rem_6rem]"
              >
                <span className="text-muted-foreground">{CHANNEL[r.channel]}</span>
                <span className="min-w-0 break-all">
                  {r.person ? (
                    <Link href={`/leads/${r.person.id}`} className="font-semibold underline-offset-4 hover:underline">
                      {r.person.name ?? (r.channel === "email" ? r.address : formatE164(r.address))}
                    </Link>
                  ) : (
                    <span className="font-semibold">{r.channel === "email" ? r.address : formatE164(r.address)}</span>
                  )}
                  <span className="block text-xs text-muted-foreground lg:hidden">
                    {r.label}, {when(r.at)}
                  </span>
                </span>
                <span className="hidden text-muted-foreground lg:block">{r.label}</span>
                <span className="hidden text-muted-foreground tabular lg:block">{when(r.at)}</span>
                <span className="sm:text-right">
                  {canRemove && r.reason !== "stop" && r.channel !== "call" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => run(() => removeOptOut({ channel: r.channel as "email" | "sms", address: r.address }), { onOk: () => toast("Removed from the list") })}
                    >
                      Remove
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </Section>
  );
}
