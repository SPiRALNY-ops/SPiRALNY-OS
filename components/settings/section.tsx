import { InfoTip } from "@/components/analytics/info-tip";

/**
 * One Settings page's content: its title (under the page's "Settings"), at most one plain line, more
 * behind the "?", actions on the right, then the content.
 */
export function Section({
  id,
  title,
  intro,
  info,
  actions,
  children,
}: {
  id: string;
  title: string;
  intro?: React.ReactNode;
  /** More about it, behind a "?" beside the title. */
  info?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 id={id} className="text-xl leading-tight font-bold tracking-tight">
              {title}
            </h2>
            {info && <InfoTip label={`About ${title.toLowerCase()}`}>{info}</InfoTip>}
          </div>
          {intro && <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{intro}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export const fieldLabel = "text-sm font-semibold";
export const hint = "text-xs text-muted-foreground";
