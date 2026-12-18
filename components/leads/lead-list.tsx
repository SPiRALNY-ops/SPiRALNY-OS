import Link from "next/link";
import { hasFilters, leadsHref, PAGE_SIZE, type LeadsView } from "@/lib/leads/params";
import { formatFull } from "@/lib/format";
import { formatPhone } from "@/lib/leads/format";
import { LIST_SORTS, PLAN_LABELS, sourceLabel, stageLabel, type LeadCard, type ListData, type Person } from "@/lib/leads/types";
import { Assignee, LastMessageLine, NextTaskLine } from "./lead-card";
import { LeadLink } from "./lead-link";
import { NoMatches } from "./no-matches";
import { ListControls } from "./list-controls";
import { PageCheck, RowCheck, SelectionProvider } from "./list-selection";
import { STAGE_MARKS } from "./stage-series";

const dash = <span className="text-muted-foreground">—</span>;

/** The way to reach them, unless it's already their name. */
const contactOf = (card: LeadCard) => {
  const c = card.email ?? (card.phone ? formatPhone(card.phone) : null);
  return c && c !== card.name ? c : null;
};

/**
 * The wide table's last column: when they came in, or the date the list is sorted by when that's
 * another one (no column of its own shows it), so the order can be read.
 */
const DATE_COLUMN: Partial<Record<LeadsView["sort"], { title: string; value: (card: LeadCard) => string }>> = {
  moved: { title: "In stage since", value: (card) => (card.stageKnown ? card.stageChangedLabel : "From HighLevel") },
  contact: { title: "Last contact", value: (card) => card.lastContactedLabel ?? "Never" },
};
const CAME_IN = { title: "Came in", value: (card: LeadCard) => card.firstSeenLabel };

/** The figure each sort is about, for the right side of a phone row. */
function sortFigure(card: LeadCard, sort: LeadsView["sort"]): string {
  if (sort === "contact") return card.lastContactedLabel ? `Contacted ${card.lastContactedLabel}` : "Never contacted";
  // "In stage since": a lead that came in and never moved is in its first stage since it came in.
  if (sort === "moved") return card.stageKnown ? `In stage since ${card.stageChangedLabel}` : "From HighLevel";
  if (sort === "name") return card.lastMessage?.when ?? card.firstSeenLabel;
  if (sort === "due") return card.nextTask?.dueOn ? card.nextTask.label : "No task due";
  return card.firstSeenLabel;
}

/**
 * Every lead that matches, as rows: a table from `xl` (where every column fits), a list below that.
 * Plan, source, state, next task and assignee only get a column when some lead on the page has one.
 */
export function LeadList({ data, view, stageCounts, team }: { data: ListData; view: LeadsView; stageCounts: Record<string, number>; team: Person[] }) {
  const shown = data.rows.length;
  const sortLabel = LIST_SORTS.find((s) => s.key === view.sort)!.label.toLowerCase();
  const dates = DATE_COLUMN[view.sort] ?? CAME_IN;
  const has = {
    plan: data.rows.some((r) => r.plan),
    source: data.rows.some((r) => r.source !== "unknown"),
    state: data.rows.some((r) => r.state),
    task: data.rows.some((r) => r.nextTask),
    assigned: data.rows.some((r) => r.assigned),
  };
  return (
    // While leads are chosen, room under the last row and "Show more", so the floating bar never covers them.
    <section aria-labelledby="list-title" className="flex flex-col gap-3 has-[[data-bulk-bar]]:pb-28 sm:has-[[data-bulk-bar]]:pb-20">
      <h2 id="list-title" className="sr-only">
        {data.total === 0 ? "No leads match" : `${formatFull(data.total)} ${data.total === 1 ? "lead" : "leads"}`}
        {view.filters.stage ? ` in ${stageLabel(view.filters.stage)}` : ""}, {sortLabel}
      </h2>
      <ListControls view={view} stageCounts={stageCounts} />

      {data.total === 0 ? (
        hasFilters({ ...view.filters, stage: null }) || view.filters.stage ? (
          <NoMatches view={view} />
        ) : (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody in Leads yet.</p>
        )
      ) : (
        <SelectionProvider
          rows={data.rows.map((c) => ({ id: c.id, name: c.name, stage: c.stage, assignedId: c.assigned?.id ?? null }))}
          total={data.total}
          query={leadsHref({ ...view, limit: 0 }).split("?")[1] ?? ""}
          team={team}
          sort={view.sort}
        >
        <div className="overflow-hidden rounded-2xl border bg-card">
          {/* Phones to laptops: a list; the figure it's sorted by on the right. From 768 wide, two lines:
              the name, stage and figure; then the last message, the next task and who has them. */}
          <ul className="divide-y xl:hidden">
            {data.rows.map((card) => (
              <li key={card.id} className="relative flex flex-col gap-1 px-4 py-3 transition-colors hover:bg-muted/40 md:py-2.5">
                <div className="flex items-center gap-2">
                  <RowCheck id={card.id} name={card.name} className="-ml-1" />
                  <StageDot stage={card.stage} />
                  <LeadLink
                    id={card.id}
                    className="min-w-0 truncate font-semibold after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
                  >
                    {card.name}
                  </LeadLink>
                  {card.unread > 0 && (
                    <span className="size-2 shrink-0 rounded-full bg-brand">
                      <span className="sr-only">Unread reply</span>
                    </span>
                  )}
                  <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">
                    {stageLabel(card.stage)}
                    {card.plan ? `, ${PLAN_LABELS[card.plan]}` : ""}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">{sortFigure(card, view.sort)}</span>
                </div>
                <div className="flex flex-col gap-1 pl-4 md:flex-row md:items-center md:gap-4">
                  <LastMessageLine card={card} className="md:flex-1" />
                  <p className="text-xs text-muted-foreground md:hidden">
                    {stageLabel(card.stage)}
                    {card.plan ? `, ${PLAN_LABELS[card.plan]}` : ""}
                    {card.assigned ? `, assigned to ${card.assigned.name}` : ""}
                  </p>
                  {card.nextTask && <NextTaskLine task={card.nextTask} oneLine className="md:max-w-[45%] md:shrink-0 md:items-center" />}
                  {card.assigned && <Assignee name={card.assigned.name} className="hidden md:inline-flex" />}
                </div>
              </li>
            ))}
          </ul>

          {/* Wide screens: fixed columns, so long names and messages are cut short instead of widening the
              table; plan, source and state join from 1536 wide, where they fit. */}
          <table className="hidden w-full table-fixed text-sm xl:table">
            <caption className="sr-only">Leads, {sortLabel}</caption>
            <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="w-11 py-1.5 pl-3">
                  <PageCheck />
                </th>
                <th scope="col" className="w-[20%] py-2.5 pr-3 pl-1 font-medium">Name</th>
                <th scope="col" className="w-44 py-2.5 pr-3 font-medium">Stage</th>
                <th scope="col" className="py-2.5 pr-3 font-medium">Last message</th>
                {has.plan && <th scope="col" className="hidden w-40 py-2.5 pr-3 font-medium 2xl:table-cell">Plan</th>}
                {has.source && <th scope="col" className="hidden w-24 py-2.5 pr-3 font-medium 2xl:table-cell">Source</th>}
                {has.state && <th scope="col" className="hidden w-14 py-2.5 pr-3 font-medium 2xl:table-cell">State</th>}
                {has.task && <th scope="col" className="w-48 py-2.5 pr-3 font-medium whitespace-nowrap">Next task</th>}
                <th scope="col" className={`py-2.5 font-medium whitespace-nowrap ${dates === CAME_IN ? "w-28" : "w-32"} ${has.assigned ? "pr-3" : "pr-4"}`}>
                  {dates.title}
                </th>
                {has.assigned && (
                  <th scope="col" className="w-14 py-2.5 pr-4 font-medium">
                    <span className="sr-only">Assigned to</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.rows.map((card) => (
                <tr key={card.id} className="relative align-middle transition-colors hover:bg-muted/40">
                  <td className="py-2.5 pl-3">
                    <RowCheck id={card.id} name={card.name} />
                  </td>
                  <td className="py-2.5 pr-3 pl-1">
                    {/* Two lines tall either way (every row the same height); a name alone sits in the middle, level with the row. */}
                    <div className="flex min-h-9 flex-col justify-center">
                    <div className="flex items-center gap-2">
                      <LeadLink
                        id={card.id}
                        className="min-w-0 truncate font-semibold after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
                      >
                        {card.name}
                      </LeadLink>
                      {card.unread > 0 && (
                        <span className="size-2 shrink-0 rounded-full bg-brand">
                          <span className="sr-only">Unread reply</span>
                        </span>
                      )}
                    </div>
                    {contactOf(card) && <div className="h-4 truncate text-xs leading-4 text-muted-foreground">{contactOf(card)}</div>}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <StageDot stage={card.stage} />
                      <span className="truncate">{stageLabel(card.stage)}</span>
                    </span>
                  </td>
                  <td className="py-2.5 pr-3">
                    {card.lastMessage ? (
                      // When first (muted, in a fixed width), so it never reads as part of the next column.
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="w-14 shrink-0 text-xs text-muted-foreground">{card.lastMessage.when}</span>
                        <LastMessageLine card={card} className="min-w-0 flex-1" />
                      </div>
                    ) : (
                      <span className="text-muted-foreground">Nothing yet</span>
                    )}
                  </td>
                  {has.plan && <td className="hidden truncate py-2.5 pr-3 2xl:table-cell">{card.plan ? PLAN_LABELS[card.plan] : dash}</td>}
                  {has.source && <td className="hidden truncate py-2.5 pr-3 2xl:table-cell">{card.source === "unknown" ? dash : sourceLabel(card.source)}</td>}
                  {has.state && <td className="hidden py-2.5 pr-3 2xl:table-cell">{card.state ?? dash}</td>}
                  {has.task && <td className="py-2.5 pr-3">{card.nextTask ? <NextTaskLine task={card.nextTask} /> : dash}</td>}
                  <td className={`truncate py-2.5 text-muted-foreground ${has.assigned ? "pr-3" : "pr-4"}`}>{dates.value(card)}</td>
                  {has.assigned && <td className="py-2.5 pr-4 text-right">{card.assigned ? <Assignee name={card.assigned.name} /> : null}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </SelectionProvider>
      )}

      {data.total > shown && (
        <Link
          href={leadsHref(view, { limit: view.limit + PAGE_SIZE })}
          scroll={false}
          className="self-start rounded-full border bg-card px-3.5 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          Show {Math.min(data.total - shown, PAGE_SIZE)} more of {formatFull(data.total)}
        </Link>
      )}
    </section>
  );
}

function StageDot({ stage }: { stage: LeadCard["stage"] }) {
  return <span aria-hidden className="size-2 shrink-0 rounded-full" style={STAGE_MARKS[stage]} />;
}
