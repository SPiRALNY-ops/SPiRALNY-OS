import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { FORM_KINDS } from "@/lib/forms/definition";
import type { FormSummary } from "@/lib/forms/store";
import { Section } from "./section";

/** "4 sent in the last 30 days, 147 in all." */
export function sentCounts(f: Pick<FormSummary, "entries" | "recent">): string {
  if (!f.entries) return "Nothing sent yet.";
  return `${f.recent} sent in the last 30 days, ${f.entries.toLocaleString("en-US")} in all.`;
}

/** Settings → Forms: the contact form and the Welcome forms, each with how much it's used. */
export function FormsSection({ forms }: { forms: FormSummary[] }) {
  return (
    <Section
      id="forms"
      title="Forms"
      intro={
        <>
          The forms HighLevel hosted, now in Spiral OS: the contact form on spiralny.com and the three Welcome forms new agents fill in. What people send lands on their
          lead, with their answers.
        </>
      }
    >
      <ul className="divide-y rounded-2xl border bg-card">
        {forms.map((f) => (
          <li key={f.slug} className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:p-5">
            <div className="min-w-0">
              <h3 className="font-bold">{f.name}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {FORM_KINDS[f.kind]}
                {f.status === "paused" ? ", paused" : ""}. {sentCounts(f)}
              </p>
            </div>
            <Link
              href={`/settings/forms/${f.slug}`}
              className="inline-flex min-h-6 shrink-0 items-center gap-1 text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {f.kind === "welcome" ? "Questions and links" : "Questions and embed code"}
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
