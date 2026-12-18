"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createLead, restoreLead } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { ChoiceSelect, choiceValue } from "@/components/ui/choice-select";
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
  // Closing on the way to a lead's page: focus mustn't jump back to "Add lead" on the board being left.
  const toLead = useRef(false);
  const openLead = (id: string) => {
    toLead.current = true;
    setOpen(false);
    router.push(`/leads/${id}`);
  };

  function submit(form: FormData) {
    // The menus send "nothing chosen" as their own mark: back to "".
    const input = Object.fromEntries([...form.entries()].map(([k, v]) => [k, choiceValue(v)]));
    setProblem(null);
    // Said beside the two fields that need it, before asking the server.
    if (!String(input.email ?? "").trim() && !String(input.phone ?? "").trim()) {
      setProblem({ error: "Add an email or a phone number, so the team can reach them.", code: "no_contact" });
      document.getElementById("lead-email")?.focus();
      return;
    }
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
        {/* onSubmit, not action: a form action empties the fields even when the save fails. */}
        <form
          key={round}
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
          className="flex flex-col gap-4"
          noValidate
        >
          <Field label="Name" htmlFor="lead-name">
            <Input id="lead-name" name="fullName" autoComplete="off" maxLength={120} autoFocus />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Email" htmlFor="lead-email">
              <Input
                id="lead-email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="off"
                maxLength={200}
                aria-invalid={problem?.code === "no_contact" || undefined}
                aria-describedby={problem?.code === "no_contact" ? "lead-reach" : undefined}
              />
            </Field>
            <Field label="Phone" htmlFor="lead-phone">
              <Input
                id="lead-phone"
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                maxLength={30}
                aria-invalid={problem?.code === "no_contact" || undefined}
                aria-describedby={problem?.code === "no_contact" ? "lead-reach" : undefined}
              />
            </Field>
            {problem?.code === "no_contact" && (
              <p id="lead-reach" role="alert" className="-mt-2 text-sm font-semibold text-bad sm:col-span-2">
                {problem.error}
              </p>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Plan" htmlFor="lead-plan">
              <ChoiceSelect id="lead-plan" name="plan" defaultValue="" choices={[{ value: "", label: "Not known yet" }, ...PLANS.map((p) => ({ value: p, label: PLAN_LABELS[p] }))]} />
            </Field>
            <Field label="State" htmlFor="lead-state">
              <ChoiceSelect id="lead-state" name="state" defaultValue="" choices={[{ value: "", label: "Not known yet" }, ...STATES.map((s) => ({ value: s, label: STATE_LABELS[s] }))]} />
            </Field>
            <Field label="Source" htmlFor="lead-source">
              <ChoiceSelect
                id="lead-source"
                name="source"
                defaultValue=""
                choices={LEAD_SOURCES.map((s) => ({ value: s.key === "unknown" ? "" : s.key, label: s.label }))}
              />
            </Field>
          </div>
          <Field label="Assigned to" htmlFor="lead-assigned">
            {/* Whoever adds a lead by hand usually has them. */}
            <ChoiceSelect
              id="lead-assigned"
              name="assignedTo"
              defaultValue={team.some((t) => t.id === viewerId) ? viewerId : ""}
              choices={[{ value: "", label: "Nobody yet" }, ...team.map((t) => ({ value: t.id, label: t.id === viewerId ? `${t.name} (you)` : t.name }))]}
            />
          </Field>
          <Field label="Note" htmlFor="lead-note" hint="Optional">
            <Textarea id="lead-note" name="note" rows={3} maxLength={5000} placeholder="What they asked about, when to call back…" />
          </Field>

          {problem && problem.code !== "no_contact" && (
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

          {/* Stays in view at the bottom while the fields scroll (a phone shows only part of the form).
              Stuck at the dialog's own edge (-1rem: past its padding, where the footer's -mb-4 puts it at
              rest), so it neither floats above the edge nor climbs onto the Note field. */}
          <DialogFooter className="sticky -bottom-4 z-10 bg-popover">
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
