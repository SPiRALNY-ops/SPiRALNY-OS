import Link from "next/link";
import type { Attention } from "@/lib/leads/attention";
import { hasFilters, leadsHref, type LeadsView } from "@/lib/leads/params";
import { stageLabel } from "@/lib/leads/types";

/** A chip above the board that found nobody: what it looks for, in words. */
const NOBODY: Record<Attention, { title: string; about: string }> = {
  waiting: { title: "Nobody is waiting for a first call", about: "New leads nobody has called, texted or emailed yet show up here." },
  unread: { title: "No unread replies", about: "Replies nobody on the team has opened yet show up here." },
  reply: { title: "Nobody needs a reply", about: "Leads whose last email, text or missed call hasn't been answered show up here." },
  due: { title: "No tasks are due", about: "Leads with a task due today or earlier show up here." },
};

/**
 * Nobody to show, said for what it is (a search, filters, a chip above the board or a stage in the
 * list), with the way back.
 */
export function NoMatches({ view }: { view: LeadsView }) {
  const f = view.filters;
  const q = f.q.trim();
  // The board always shows every stage; only the list narrows to one.
  const stage = view.view === "list" ? f.stage : null;
  const clearAll = leadsHref(view, { filters: { q: "", plan: null, source: null, state: null, origin: null, tag: null, assigned: null, show: null, stage: null }, limit: 0 });
  const others = Boolean(f.plan || f.source || f.state || f.origin || f.tag || f.assigned);

  let title: string;
  let about: string | null;
  const links: { href: string; label: string }[] = [];
  if (q) {
    title = `No one matches “${q}”`;
    about = "Search looks at names, emails and phone numbers of everyone in Leads.";
    links.push({ href: leadsHref(view, { filters: { q: "" }, limit: 0 }), label: "Clear the search" });
    if (hasFilters({ ...f, q: "" })) links.push({ href: clearAll, label: "Clear all filters" });
  } else if (others) {
    title = "No one matches these filters";
    about = "Take a filter off, or clear them all.";
    links.push({ href: clearAll, label: "Clear all filters" });
  } else if (f.show) {
    title = stage ? `${NOBODY[f.show].title} in ${stageLabel(stage)}` : NOBODY[f.show].title;
    about = NOBODY[f.show].about;
    if (stage) links.push({ href: leadsHref(view, { filters: { stage: null }, limit: 0 }), label: "Every stage" });
    links.push({ href: clearAll, label: view.view === "list" ? "Show all leads" : "Show the whole board" });
  } else {
    title = stage ? `Nobody is in ${stageLabel(stage)} right now` : "Nobody in Leads yet";
    about = null;
    links.push({ href: clearAll, label: "Show every stage" });
  }

  return (
    <div role="status" className="flex flex-col items-start gap-3 rounded-2xl border bg-card p-6 sm:p-8">
      {/* A long search typed without spaces wraps anywhere rather than widening a phone's page. */}
      <p className="max-w-full font-semibold wrap-anywhere">{title}</p>
      {about && <p className="max-w-prose text-sm text-muted-foreground">{about}</p>}
      <div className="flex flex-wrap gap-2">
        {links.map((l) => (
          <Link key={l.label} href={l.href} className={pillLink}>
            {l.label}
          </Link>
        ))}
      </div>
    </div>
  );
}

const pillLink =
  "inline-flex h-9 items-center rounded-full border px-4 text-sm font-semibold transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
