"use client";

import { useEffect } from "react";
import Link from "next/link";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A page (or the whole shell) failed to draw: what happened in words, and a way to try again. */
export function WentWrong({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error && "digest" in error ? String((error as Error & { digest?: string }).digest ?? "") : "";
  return (
    <div role="alert" className="flex max-w-2xl items-start gap-3 rounded-2xl border bg-card p-5 sm:p-6">
      <TriangleAlert aria-hidden className="mt-0.5 size-5 shrink-0 text-bad" />
      <div>
        <p className="font-bold">Something went wrong on this page</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Nothing you saved is lost. Try again, and if it keeps happening, tell OpsLabs{digest ? ` (reference ${digest})` : ""}.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={() => retry()}>
            <RefreshCw aria-hidden />
            Try again
          </Button>
          <Button variant="outline" asChild>
            <Link href="/leads">Go to Leads</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
