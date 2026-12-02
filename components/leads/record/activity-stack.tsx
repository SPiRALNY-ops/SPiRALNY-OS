export type ActivitySection = { key: string; label: string; count?: number; content: React.ReactNode };

/**
 * The right column of a lead: Tasks, Notes and History always; Meetings, Automations and Files only
 * when there's something in them. One under another (no tabs), so what's next, what was said and
 * what happened all read at a glance, and the column is never an empty tab.
 */
export function ActivityStack({ sections }: { sections: ActivitySection[] }) {
  return (
    <div className="flex flex-col divide-y">
      {sections.map((s) => (
        <div key={s.key} className="px-4 pt-3.5 pb-4">
          {/* What the eye reads; each panel names itself to a screen reader with its own heading. */}
          <p aria-hidden className="mb-2.5 flex items-baseline gap-1.5 text-sm font-semibold">
            {s.label}
            {s.count ? <span className="font-normal text-muted-foreground tabular">{s.count}</span> : null}
          </p>
          {s.content}
        </div>
      ))}
    </div>
  );
}
