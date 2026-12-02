import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { FORM_KINDS } from "@/lib/forms/definition";
import type { FormSummary } from "@/lib/forms/store";
import { Panel, Section } from "./section";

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
      intro="The contact form on spiralny.com and the Welcome forms new agents fill in."
      info="These are the forms HighLevel hosted, now in Spiral OS. What people send lands on their lead, with their answers."
    >
      <Panel>
        <ul>
          {forms.map((f) => (
            <li
              key={f.slug}
              className="group relative grid items-center gap-x-6 gap-y-1 border-b px-5 py-4 transition-colors last:rounded-b-2xl last:border-b-0 first:rounded-t-2xl hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_8rem_auto]"
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold">
                  <Link
                    href={`/settings/forms/${f.slug}`}
                    className="after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
                  >
                    {f.name}
                  </Link>
                </h3>
                <p className="mt-0.5 text-[13px] text-muted-foreground">
                  {FORM_KINDS[f.kind]}
                  <span className="lg:hidden">. {sentCounts(f)}</span>
                </p>
              </div>
              <p className="hidden text-[13px] text-muted-foreground lg:block">{sentCounts(f)}</p>
              <p className="hidden lg:block">
                {f.status === "paused" ? (
                  <span className="rounded-full border px-2 py-0.5 text-xs font-semibold">Paused</span>
                ) : (
                  <span className="text-[13px] text-muted-foreground">Taking answers</span>
                )}
              </p>
              <span aria-hidden className="hidden items-center gap-1 text-sm font-semibold text-muted-foreground group-hover:text-foreground sm:inline-flex">
                {f.kind === "welcome" ? "Questions and links" : "Questions and embed code"}
                <ArrowRight className="size-3.5" />
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </Section>
  );
}
