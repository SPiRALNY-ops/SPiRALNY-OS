import Link from "next/link";

/** "This page isn't here", in the shell's own look, with the way back to work. */
export function NotHere() {
  return (
    <div className="flex flex-col items-start gap-3 rounded-2xl border bg-card p-6 sm:p-8">
      <p className="text-lg font-bold">This page isn&apos;t here</p>
      <p className="max-w-prose text-sm text-muted-foreground">The address may be mistyped, or the page has moved. Leads, Analytics and Settings are in the menu.</p>
      <div className="flex flex-wrap gap-2">
        <Link
          href="/leads"
          className="inline-flex min-h-9 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Go to Leads
        </Link>
        <Link href="/analytics" className="inline-flex min-h-9 items-center rounded-full border px-4 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Analytics
        </Link>
      </div>
    </div>
  );
}
