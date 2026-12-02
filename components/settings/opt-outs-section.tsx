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
import { Section } from "./section";

const CHANNEL: Record<OptOutRow["channel"], string> = { email: "Email", sms: "Texts", call: "Calls" };

/** Everyone who must not get email or texts: who, why, since when. Add one by hand; lift one (not a STOP). */
export function OptOutsSection({ data, q, canRemove }: { data: { rows: OptOutRow[]; total: number }; q: string; canRemove: boolean }) {
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [address, setAddress] = useState("");
  const { pending, run } = useLeadAction();
  return (
    <Section
      id="opt-outs"
      title="Opt-outs"
      intro="Nothing is ever sent to these. People land here by replying STOP, unsubscribing, a bounced email, or by hand."
    >
      <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-5">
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
          className="flex flex-wrap items-end gap-2"
        >
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Stop
            <select value={channel} onChange={(e) => setChannel(e.target.value as "email" | "sms")} className={`${selectClass} w-32`}>
              <option value="email">Email</option>
              <option value="sms">Texts</option>
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-semibold">
            To
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={channel === "email" ? "name@example.com" : "(917) 555-0100"}
              className="h-9 font-normal"
            />
          </label>
          <Button type="submit" disabled={pending || !address.trim()}>
            Add
          </Button>
        </form>
        <form action="/settings#opt-outs" className="relative max-w-md" role="search">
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
        <p className="text-sm text-muted-foreground">
          {q ? `${data.total} matching “${q}”.` : data.total === 1 ? "1 on the list." : `${data.total.toLocaleString("en-US")} on the list.`}
          {data.total > data.rows.length && ` Showing the newest ${data.rows.length}.`}
        </p>
        {data.rows.length > 0 && (
          <ul className="divide-y">
            {data.rows.map((r) => (
              <li key={`${r.channel}:${r.address}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                <span className="w-14 shrink-0 text-muted-foreground">{CHANNEL[r.channel]}</span>
                <span className="min-w-0 flex-1 break-all">
                  {r.person ? (
                    <Link href={`/leads/${r.person.id}`} className="font-semibold underline-offset-4 hover:underline">
                      {r.person.name ?? (r.channel === "email" ? r.address : formatE164(r.address))}
                    </Link>
                  ) : (
                    <span className="font-semibold">{r.channel === "email" ? r.address : formatE164(r.address)}</span>
                  )}
                  <span className="block text-xs text-muted-foreground">
                    {r.label}, {new Date(r.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </span>
                </span>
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
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
