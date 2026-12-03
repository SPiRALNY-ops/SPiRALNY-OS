import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { FORM_KINDS } from "@/lib/forms/definition";
import type { FormSummary } from "@/lib/forms/store";
import { Panel, Section } from "./section";

/** "4 answers in the last 30 days, 147 in all." */
export function sentCounts(f: Pick<FormSummary, "entries" | "recent">): string {
  if (!f.entries) return "No answers yet.";
  return `${f.recent} ${f.recent === 1 ? "answer" : "answers"} in the last 30 days, ${f.entries.toLocaleString("en-US")} in all.`;
}

/** Who each library form is for (a form made or renamed later says its kind). */
const WHO: Record<string, string> = {
  contact: "The form on spiralny.com's contact page.",
  welcome: "Sent to new agents on the 90% and 100% plans: sets up their SPiRALNY email and Cloud login.",
  "welcome-referral": "Sent to new referral agents: sets up their SPiRALNY Cloud login.",
  "welcome-park-license": "Sent to new Park Your License agents: nothing to set up.",
};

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
              className="group relative grid items-center gap-x-6 gap-y-1 border-b px-5 py-4 transition-colors last:rounded-b-2xl last:border-b-0 first:rounded-t-2xl hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_8rem_1rem]"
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
                {/* Who it's for; on narrower screens, its use and state too. */}
                <p className="mt-0.5 text-[13px] text-muted-foreground">
                  <span>{WHO[f.slug] ?? (FORM_KINDS[f.kind] !== f.name ? `${FORM_KINDS[f.kind]}.` : "")} </span>
                  <span className="lg:hidden">
                    {sentCounts(f)}
                    {f.status === "paused" && <span className="font-semibold text-foreground"> Paused.</span>}
                  </span>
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
              <ChevronRight aria-hidden className="hidden size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block" />
            </li>
          ))}
        </ul>
      </Panel>
    </Section>
  );
}
