import Link from "next/link";
import { parts } from "@/lib/automations/preview";

/** Pieces the Newsletters list and a newsletter's page share. */

/** A thin bar for how far one going out has got (ink on a hairline track; orange is never a fill). */
export function Progress({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1.5 w-full max-w-64 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-foreground transition-[width]" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Reasons to wait that Settings → Sending can change (a mailbox or a missing key can't be). */
export const SETTLED_IN_SENDING = /switched off|in Test|paused|postal address/;

export function SendingLink() {
  return (
    <>
      {" "}
      Change it in{" "}
      <Link href="/settings/sending" className="font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
        Sending
      </Link>
      .
    </>
  );
}

/** A subject with its fields as labelled blanks ("News for [first name]"), never {{codes}}. */
export function SubjectWords({ subject, empty = "No subject yet" }: { subject: string; empty?: string }) {
  const ps = parts(subject.trim());
  if (!ps.length) return <span className="font-normal text-muted-foreground">{empty}</span>;
  return (
    <>
      {ps.map((p, i) =>
        typeof p === "string" ? (
          <span key={i}>{p}</span>
        ) : (
          <span key={i} className="mx-0.5 rounded border border-dashed border-muted-foreground px-1">
            {p.field}
          </span>
        ),
      )}
    </>
  );
}
