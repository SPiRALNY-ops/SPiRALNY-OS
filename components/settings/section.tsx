import { Children } from "react";
import { InfoTip } from "@/components/analytics/info-tip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * One Settings page's content: its title (the panel beside it says "Settings"), at most one plain
 * line, more behind the "?", actions on the right, then the content.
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
    <section aria-labelledby={id} className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 id={id} className="text-[22px] leading-tight font-bold tracking-tight">
              {title}
            </h2>
            {info && <InfoTip label={title.toLowerCase()}>{info}</InfoTip>}
          </div>
          {intro && <p className="mt-1.5 max-w-3xl text-sm text-muted-foreground">{intro}</p>}
        </div>
        {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Panels side by side on wide screens (each keeps a comfortable width), one under another below. */
export const PANELS = "grid items-start gap-6 2xl:grid-cols-2";

/**
 * One surface of a Settings page: an optional heading with a line under it and actions, then its rows
 * divided by hairlines.
 */
export function Panel({
  id,
  title,
  description,
  actions,
  children,
  className,
}: {
  id?: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  const body = Children.toArray(children).length > 0;
  return (
    <section aria-labelledby={title && id ? id : undefined} className={cn("min-w-0 rounded-2xl border bg-card", className)}>
      {title && (
        <header className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 py-4", body && "border-b")}>
          <div className="min-w-0">
            <h3 id={id} className="font-bold">
              {title}
            </h3>
            {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {body && <div className="divide-y">{children}</div>}
    </section>
  );
}

/** A row inside a Panel: its name on the left (16rem), the rest on the right; stacked on phones. */
export const ROW = "grid gap-3 px-5 py-4 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] md:gap-8";

/**
 * A setting inside a Panel: its name and a short line on the left, the control on the right; stacked
 * on phones.
 */
export function SettingRow({
  label,
  htmlFor,
  description,
  children,
  className,
}: {
  label: React.ReactNode;
  /** The control's id, so the name is its label. */
  htmlFor?: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const Label = htmlFor ? "label" : "p";
  return (
    <div className={cn(ROW, className)}>
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-sm font-semibold">
          {label}
        </Label>
        {description && <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * Under a Settings form, a direct child of the form (so it can follow the page down while something
 * isn't saved): "Save changes", "Undo changes", and a line saying so. While it floats it lifts toasts
 * above it (`data-change-bar`).
 */
export function SaveBar({ dirty, pending, onUndo }: { dirty: boolean; pending: boolean; onUndo?: () => void }) {
  // Under the content's left edge (where the panels start), whether one panel or two side by side.
  return (
    <div data-change-bar={dirty ? "" : undefined} className={cn("z-10 flex flex-wrap items-center gap-3", dirty && "sticky bottom-4")}>
      <Button type="submit" disabled={pending || !dirty} className={cn(dirty && "shadow-md")}>
        {dirty ? "Save changes" : "Saved"}
      </Button>
      {dirty && onUndo && (
        <Button type="button" variant="outline" onClick={onUndo} className="shadow-md">
          Undo changes
        </Button>
      )}
      {dirty && <p className="rounded-full bg-background/90 px-2 text-sm text-muted-foreground">Changes not saved yet</p>}
    </div>
  );
}

export const fieldLabel = "text-sm font-semibold";
export const hint = "text-[13px] leading-snug text-muted-foreground";
