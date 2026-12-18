"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InfoTip } from "@/components/analytics/info-tip";
import { CircleAlert, CircleCheck, Clock, Loader2, MinusCircle, UserRound } from "lucide-react";
import { toast } from "sonner";
import { approveAction, declineAction, retryAction } from "@/app/(os)/onboarding/actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Connections } from "@/lib/onboarding/server";
import type { OnboardingView, Steps } from "@/lib/onboarding/store";
import { cn } from "@/lib/utils";

type Item = OnboardingView & { sentLabel: string; finishedLabel: string | null };

const phone = (p: string | null) => (p ? p.replace(/^(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3") : null);

/** A moment inside a sentence: "today, 4:39 PM" and "yesterday, …" lower-case; weekdays and months keep their capital. */
const inSentence = (label: string) => label.replace(/^(Today|Yesterday|Tomorrow)\b/, (w) => w.toLowerCase());

/**
 * Onboarding: what needs a person first (stuck set-ups, then Welcome forms waiting for a yes), then
 * what's being set up, then what finished lately. Every card says exactly what Spiral OS will make.
 */
export function OnboardingBoard({ items, connections, manager }: { items: Item[]; connections: Connections; manager: boolean }) {
  const stuck = items.filter((i) => i.status === "needs_attention");
  const waiting = items.filter((i) => i.status === "waiting");
  const working = items.filter((i) => i.status === "approved" || i.status === "working");
  const finished = items.filter((i) => i.status === "done" || i.status === "declined");
  const router = useRouter();
  // While something is being set up, the page follows along every few seconds.
  useEffect(() => {
    if (!working.length) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [working.length, router]);
  // In plain words for the team; what exactly is missing is behind the "?" for OpsLabs.
  const missing = [!connections.google && "Google accounts", !connections.wordpress && "SPiRALNY Cloud logins"].filter(Boolean) as string[];
  const missingTech = [
    !connections.google && "Google: the service account with its own admin role (Directory API).",
    !connections.wordpress && "SPiRALNY Cloud: a WordPress Application Password for spiralny.com.",
  ].filter(Boolean) as string[];

  return (
    <div className="flex flex-col gap-8">
      {missing.length > 0 && (
        <p className="flex items-start gap-2 rounded-xl border px-4 py-3 text-sm">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            Spiral OS can&apos;t make {missing.join(" or ")} yet. You can still approve; {missing.length === 1 ? "that step waits" : "those steps wait"} here
            until OpsLabs connects {missing.length === 1 ? "it" : "them"}, then carry on with Try again.
            {manager && (
              <InfoTip label="What's missing">
                {missingTech.map((t) => (
                  <span key={t} className="block">
                    {t}
                  </span>
                ))}
              </InfoTip>
            )}
          </span>
        </p>
      )}

      {/* What needs the team on the left; what's done beside it on a wide screen. */}
      <div className="grid items-start gap-8 2xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-8">
          {stuck.length > 0 && (
            <Group title="Needs a look" note="Spiral OS stopped and is waiting for you. Nothing was made twice.">
              {stuck.map((o) => (
                <Card key={o.id} o={o} connections={connections} />
              ))}
            </Group>
          )}

          <Group
            title="Waiting for your yes"
            note="Each Google account is a paid seat, so Spiral OS sets nothing up until someone approves."
            empty="No Welcome forms waiting. When a new agent sends theirs, it shows here and the team gets a text."
          >
            {waiting.map((o) => (
              <Card key={o.id} o={o} connections={connections} />
            ))}
          </Group>

          {working.length > 0 && (
            <Group title="Being set up">
              {working.map((o) => (
                <Card key={o.id} o={o} connections={connections} />
              ))}
            </Group>
          )}
        </div>
        <Group title="Finished lately" note="The last 10." empty="Nobody has been set up through Spiral OS yet. Each one shows here once their accounts are made.">
          {finished.map((o) => (
            <FinishedRow key={o.id} o={o} />
          ))}
        </Group>
      </div>
    </div>
  );
}

function Group({ title, note, empty, children }: { title: string; note?: string; empty?: string; children: React.ReactNode[] }) {
  const id = `g-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div>
        <h2 id={id} className="text-base font-bold">
          {title}
          {children.length > 0 && <span className="font-normal text-muted-foreground"> ({children.length})</span>}
        </h2>
        {note && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{note}</p>}
      </div>
      {children.length === 0 && empty ? <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">{empty}</p> : <ul className="flex flex-col divide-y rounded-2xl border bg-card">{children}</ul>}
    </section>
  );
}

function Card({ o, connections }: { o: Item; connections: Connections }) {
  const [email, setEmail] = useState(o.googleEmail ?? "");
  const [declining, setDeclining] = useState(false);
  const { pending, run } = useLeadAction();
  const wantsGoogle = o.accounts.includes("google");
  const editable = (o.status === "waiting" || (o.status === "needs_attention" && o.steps.google?.state !== "done")) && wantsGoogle;
  const cloudLogin = wantsGoogle ? email || "their new address" : (o.personalEmail ?? "their email");
  const done = o.status === "done";
  // Accounts already made stay if it's declined (Spiral OS never deletes one).
  const made = [
    ...(o.steps.google?.state === "done" && o.googleEmail ? [`the Google account ${o.googleEmail}`] : []),
    // Asked for with no answer back: it may exist.
    ...(o.steps.google?.state === "creating" && o.googleEmail ? [`the Google account ${o.googleEmail}, if Google made it`] : []),
    ...(o.steps.wordpress?.state === "done" && !o.steps.wordpress.note?.includes("they already had one") ? ["the SPiRALNY Cloud login"] : []),
  ];
  const andList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

  return (
    <li className="p-4 sm:p-5">
      <div className="flex items-start gap-4">
        {o.photoFileId ? (
          // eslint-disable-next-line @next/next/no-img-element -- a private file, served to signed-in people only
          <img src={`/api/leads/files/${o.photoFileId}`} alt={`${o.name}'s photo`} className="size-16 shrink-0 rounded-xl border object-cover" />
        ) : (
          <div className="flex size-16 shrink-0 items-center justify-center rounded-xl border bg-muted">
            <UserRound aria-hidden className="size-6 text-muted-foreground" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 className="font-bold">
              <Link href={`/leads/${o.personId}`} className="underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {o.name}
              </Link>
            </h3>
            <span className="text-xs text-muted-foreground">
              Sent the {o.formName}, {inSentence(o.sentLabel)}
            </span>
          </div>
          <p className="mt-0.5 text-sm break-words text-muted-foreground">{[o.personalEmail, phone(o.phone)].filter(Boolean).join(", ")}</p>
          {o.bio && (
            <details className="mt-1 text-sm">
              <summary className="inline-flex min-h-6 cursor-pointer items-center font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                Their bio
              </summary>
              <p className="mt-1 whitespace-pre-wrap">{o.bio}</p>
            </details>
          )}
        </div>
      </div>

      {o.status === "needs_attention" && o.lastError && (
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-bad px-3 py-2 text-sm font-semibold text-bad">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {o.lastError}
        </p>
      )}

      <div className="mt-4 border-t pt-3">
        <p className="text-sm font-semibold">
          {done ? "What Spiral OS set up" : o.status === "declined" ? (made.length ? "Declined after some was set up" : "Declined: nothing was set up") : "What Spiral OS sets up"}
        </p>
        {(o.status !== "declined" || made.length > 0) && (
          <ul className="mt-2 flex flex-col gap-2 text-sm">
            {wantsGoogle && (
              <Step state={o.steps.google?.state}>
                {editable ? (
                  <span className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                    <label htmlFor={`email-${o.id}`}>A Google account (their SPiRALNY email):</label>
                    <Input
                      id={`email-${o.id}`}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      maxLength={120}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-8 sm:max-w-64"
                    />
                  </span>
                ) : (
                  <>
                    A Google account: <strong className="font-semibold">{o.googleEmail}</strong>, with the password they chose
                  </>
                )}
              </Step>
            )}
            {wantsGoogle && <Step state={o.steps.groups?.state}>{connections.groups.length ? `Added to ${connections.groups.join(", ")}` : "Added to the agents' group (none is set yet)"}</Step>}
            {o.accounts.includes("wordpress") && <Step state={o.steps.wordpress?.state}>A SPiRALNY Cloud login: {cloudLogin}</Step>}
            <Step state={o.steps.emails?.state}>
              {o.personalEmail ? `An email to ${o.personalEmail} saying where to sign in (never a password)` : "No email to them (no address)"}
              {connections.notify.length ? `, and the new website profile to ${connections.notify.join(", ")}` : ""}
              {o.steps.emails?.note && <span className="mt-0.5 block font-semibold text-bad">{o.steps.emails.note}</span>}
            </Step>
          </ul>
        )}
        {wantsGoogle && o.status === "waiting" && !o.hasPassword && (
          <p className="mt-2 text-sm text-bad">Their password is no longer kept (it waited over 30 days). Decline this one and send them a new Welcome link.</p>
        )}
      </div>

      {(o.status === "waiting" || o.status === "needs_attention") && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {declining ? (
            <div role="group" aria-label={`Decline ${o.name}`} className="flex flex-wrap items-center gap-2 text-sm">
              <span>
                {made.length
                  ? `Decline? Nothing more is set up and their password's hash is deleted; ${andList(made)} stay${made.length === 1 ? "s" : ""} until you remove ${made.length === 1 ? "it" : "them"}.`
                  : "Decline? Nothing is set up, and their password's hash is deleted."}
              </span>
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  run(() => declineAction({ id: o.id }), {
                    onOk: (r) =>
                      toast(`${o.name} declined`, r.made.length ? { description: `Remove ${andList(r.made)} yourself if they're not joining.`, duration: 12_000 } : undefined),
                  })
                }
              >
                Decline
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDeclining(false)}>
                Keep it
              </Button>
            </div>
          ) : (
            <>
              <Button
                disabled={pending || (wantsGoogle && o.status === "waiting" && !o.hasPassword)}
                onClick={() =>
                  run(() => (o.status === "waiting" ? approveAction : retryAction)({ id: o.id, googleEmail: wantsGoogle ? email : null }), {
                    onOk: () => toast.success(o.status === "waiting" ? `Setting up ${o.name}` : "Trying again", { description: "This page updates as each step is done." }),
                  })
                }
              >
                {pending && <Loader2 aria-hidden className="size-4 animate-spin" />}
                {o.status === "waiting" ? "Approve and set up" : "Try again"}
              </Button>
              <Button variant="outline" onClick={() => setDeclining(true)}>
                Decline
              </Button>
            </>
          )}
        </div>
      )}
      {done && o.finishedLabel && <p className="mt-3 text-xs text-muted-foreground">Finished {inSentence(o.finishedLabel)}.</p>}
    </li>
  );
}

/** A finished one, in a line: who, their new address, and how it ended. */
function FinishedRow({ o }: { o: Item }) {
  const done = o.status === "done";
  const Icon = done ? CircleCheck : MinusCircle;
  // When it ended (set up, or declined), the same time the list is sorted by.
  const when = inSentence(o.finishedLabel ?? o.sentLabel);
  // Declined part-way: what was already made stays (declining deletes nothing), so it says so.
  const made = [o.steps.google?.state === "done" && "their Google account", o.steps.wordpress?.state === "done" && "their Cloud login"].filter(Boolean);
  const outcome = done ? "Set up" : made.length ? `Declined: ${made.join(" and ")} stay${made.length === 1 ? "s" : ""}` : "Declined: nothing was set up";
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1">
        <h3 className="font-semibold">
          <Link href={`/leads/${o.personId}`} className="underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            {o.name}
          </Link>
        </h3>
        <p className="text-sm break-words text-muted-foreground">{(done && o.googleEmail) || o.personalEmail || phone(o.phone) || "No email"}</p>
      </div>
      <p className="flex items-center gap-1.5 text-sm">
        <Icon aria-hidden className={cn("size-4 shrink-0", done ? "text-foreground" : "text-muted-foreground")} />
        <span>
          <span className="font-semibold">{outcome}</span>
          <span className="text-muted-foreground">, {when}</span>
        </span>
      </p>
    </li>
  );
}

const STEP: Record<NonNullable<Steps["google"]>["state"] | "todo", { Icon: typeof Clock; label: string; tone?: string }> = {
  todo: { Icon: Clock, label: "To do" },
  creating: { Icon: Loader2, label: "Working on it" },
  done: { Icon: CircleCheck, label: "Done" },
  skipped: { Icon: MinusCircle, label: "Skipped" },
  failed: { Icon: CircleAlert, label: "Didn't work", tone: "text-bad" },
};

function Step({ state, children }: { state?: keyof typeof STEP; children: React.ReactNode }) {
  const s = STEP[state ?? "todo"];
  return (
    <li className="flex items-start gap-2">
      <s.Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground", state === "done" && "text-foreground", s.tone, state === "creating" && "animate-spin")} />
      <span className="min-w-0 flex-1 break-words">
        <span className="sr-only">{s.label}: </span>
        {children}
      </span>
    </li>
  );
}
