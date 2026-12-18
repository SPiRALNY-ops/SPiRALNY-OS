import Link from "next/link";

const primary =
  "inline-flex min-h-9 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const outline = "inline-flex min-h-9 items-center rounded-full border px-4 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * "This page isn't here", in the shell's own look, with the way back to work. One card width for
 * every such page (a lead, an automation, a form, any address); each says what wasn't found. Its title is
 * the page's one h1 (these pages have no other heading).
 */
export function NotHere({
  title = "This page isn't here",
  body = "The address may be mistyped, or the page has moved. Leads, Analytics, Onboarding and Settings are in the menu.",
  links = [
    { href: "/leads", label: "Go to Leads" },
    { href: "/analytics", label: "Go to Analytics" },
  ],
}: {
  title?: string;
  body?: string;
  links?: { href: string; label: string }[];
}) {
  return (
    <div className="flex max-w-2xl flex-col items-start gap-3 rounded-2xl border bg-card p-6 sm:p-8">
      <h1 className="text-lg font-bold">{title}</h1>
      <p className="max-w-prose text-sm text-muted-foreground">{body}</p>
      <div className="flex flex-wrap gap-2">
        {links.map((l, i) => (
          <Link key={l.href} href={l.href} className={i === 0 ? primary : outline}>
            {l.label}
          </Link>
        ))}
      </div>
    </div>
  );
}
