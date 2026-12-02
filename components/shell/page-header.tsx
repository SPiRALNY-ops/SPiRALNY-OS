import { InfoTip } from "@/components/analytics/info-tip";
import { cn } from "@/lib/utils";

/**
 * The top of a working page (Leads, Settings, Onboarding): the title with spiralny.com's orange
 * rule, at most one plain line under it, anything longer behind the "?", and the page's actions on
 * the right.
 */
export function PageHeader({
  title,
  description,
  info,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** More about the page, behind a "?" beside the title. */
  info?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-end justify-between gap-x-4 gap-y-3", className)}>
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <h1 className="brand-underline text-2xl leading-tight font-bold tracking-tight">{title}</h1>
          {info && (
            <span className="-mb-0.5 self-start pt-1">
              <InfoTip label={`About ${typeof title === "string" ? title : "this page"}`}>{info}</InfoTip>
            </span>
          )}
        </div>
        {description && <p className="mt-2.5 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
