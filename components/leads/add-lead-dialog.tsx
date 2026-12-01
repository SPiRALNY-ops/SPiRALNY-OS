"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createLead, restoreLead } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LEAD_SOURCES, PLAN_LABELS, PLANS, STATE_LABELS, STATES, type Person } from "@/lib/leads/types";
import { useLeadAction } from "./use-lead-action";

type Problem = { error: string; code?: string; id?: string };

export const selectClass =
  "h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:bg-input/30";

/**
 * Add a lead by hand (a call-in, a referral). Needs a way to reach them: an email or a phone. If
 * they're already in Spiral OS, it says so and links to them instead of making a second card.
 */
export function AddLeadDialog({ team, viewerId, children }: { team: Person[]; viewerId: string; children: React.ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0); // a fresh, empty form each time it opens
  const [problem, setProblem] = useState<Problem | null>(null);
  const { pending, run } = useLeadAction();
  // Closing on the way to a lead: focus mustn't jump back to "Add lead", outside the lead's sheet
  // (the sheet would take that as a click outside and close).
  const toLead = useRef(false);
  const openLead = (id: string) => {
    toLead.current = true;
    setOpen(false);
    router.push(`/leads/${id}`, { scroll: false });
  };

  function submit(form: FormData) {
    const input = Object.fromEntries(form.entries());
    setProblem(null);
    run(() => createLead(input), {
      onOk: (r) => {
        toast.success(`Added ${String(input.fullName || input.email || input.phone)}`);
        openLead(r.id);
      },
      onError: (r) => setProblem(r),
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setRound((n) => n + 1);
          setProblem(null);
        }
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className="max-h-[92svh] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(e) => {
          if (toLead.current) e.preventDefault();
          toLead.current = false;
        }}
      >
        <DialogHeader>
          <DialogTitle>Add a lead</DialogTitle>
          <DialogDescription>Someone who called, was referred, or reached out another way. Add an email or a phone number.</DialogDescription>
        </DialogHeader>
        <form key={round} action={submit} className="flex flex-col gap-4" noValidate>
          <Field label="Name" htmlFor="lead-name">
            <Input id="lead-name" name="fullName" autoComplete="off" maxLength={120} autoFocus />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Email" htmlFor="lead-email">
              <Input id="lead-email" name="email" type="email" inputMode="email" autoComplete="off" maxLength={200} />
            </Field>
            <Field label="Phone" htmlFor="lead-phone">
              <Input id="lead-phone" name="phone" type="tel" inputMode="tel" autoComplete="off" maxLength={30} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Plan" htmlFor="lead-plan">
              <select id="lead-plan" name="plan" className={selectClass} defaultValue="">
                <option value="">Not known yet</option>
                {PLANS.map((p) => (
                  <option key={p} value={p}>
                    {PLAN_LABELS[p]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="State" htmlFor="lead-state">
              <select id="lead-state" name="state" className={selectClass} defaultValue="">
                <option value="">Not known yet</option>
                {STATES.map((s) => (
                  <option key={s} value={s}>
                    {STATE_LABELS[s]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Source" htmlFor="lead-source">
              <select id="lead-source" name="source" className={selectClass} defaultValue="">
                {LEAD_SOURCES.map((s) => (
                  <option key={s.key} value={s.key === "unknown" ? "" : s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Assigned to" htmlFor="lead-assigned">
            <select id="lead-assigned" name="assignedTo" className={selectClass} defaultValue="">
              <option value="">Nobody yet</option>
              {team.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id === viewerId ? `${t.name} (you)` : t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note" htmlFor="lead-note" hint="Optional">
            <Textarea id="lead-note" name="note" rows={3} maxLength={5000} placeholder="What they asked about, when to call back…" />
          </Field>

          {problem && (
            <div role="alert" className="rounded-lg border border-bad/40 bg-bad/5 p-3 text-sm">
              <p className="font-semibold text-bad">{problem.error}</p>
              {problem.code === "exists" && problem.id && (
                <Link
                  href={`/leads/${problem.id}`}
                  scroll={false}
                  onClick={(e) => {
                    e.preventDefault();
                    openLead(problem.id!);
                  }}
                  className="mt-1 inline-block font-semibold underline underline-offset-4"
                >
                  Open their lead
                </Link>
              )}
              {problem.code === "removed" && problem.id && (
                <button
                  type="button"
                  className="mt-1 font-semibold underline underline-offset-4"
                  onClick={() =>
                    run(() => restoreLead({ id: problem.id }), { onOk: () => openLead(problem.id!) })
                  }
                >
                  Put them back on the board
                </button>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Adding…" : "Add lead"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor}>
        {label}
        {hint && <span className="font-normal text-muted-foreground"> ({hint.toLowerCase()})</span>}
      </Label>
      {children}
    </div>
  );
}
