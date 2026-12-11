import type { Metadata } from "next";
import Image from "next/image";
import { connection } from "next/server";
import { Suspense } from "react";
import { parseKey } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { describeUnsubscribe, type TokenInfo } from "@/lib/messaging/optout";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false } };

/**
 * The page behind "Unsubscribe" in Spiral NY's emails. Public (no sign-in), styled like the
 * sign-in card. Opening it changes nothing; the button does (a POST to /api/unsubscribe).
 */
export default function UnsubscribePage(props: PageProps<"/u/[token]">) {
  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm overflow-hidden rounded-2xl border bg-card shadow-sm">
        <div className="flex flex-col items-center bg-sidebar px-6 pt-8 pb-6">
          <Image
            src="/brand/spiralny-logo@2x.png"
            alt="SPiRALNY Real Estate"
            width={200}
            height={68}
            loading="eager"
            fetchPriority="high"
            sizes="200px"
            style={{ width: 200, height: 68, objectFit: "contain" }}
          />
        </div>
        <div className="p-6">
          <Suspense fallback={<div className="h-40" />}>
            <Body {...props} />
          </Suspense>
        </div>
      </div>
    </main>
  );
}

async function Body({ params, searchParams }: PageProps<"/u/[token]">) {
  await connection();
  const { token } = await params;
  const done = (await searchParams).done;
  let info: TokenInfo = { status: "invalid" };
  try {
    info = await describeUnsubscribe(await getDb(), token, parseKey(env().APP_ENCRYPTION_KEY));
  } catch {
    // No key on this server: shown as an invalid link.
  }

  if (info.status === "invalid" || done === "invalid") {
    return (
      <>
        <h1 className="brand-underline mb-3 text-xl font-bold">This link isn&apos;t valid</h1>
        <p className="text-sm text-muted-foreground">
          It may have been copied only in part. To stop getting emails from Spiral NY, reply to any of them with &quot;unsubscribe&quot;, or
          write to <a className="font-semibold text-foreground underline underline-offset-4" href="mailto:info@spiralny.com">info@spiralny.com</a>.
        </p>
      </>
    );
  }
  // Only what's on record: "?done=1" (where the button comes back to) never says it on its own.
  if (info.status === "already") {
    return (
      <>
        <h1 className="brand-underline mb-3 text-xl font-bold">You&apos;re unsubscribed</h1>
        <p className="text-sm text-muted-foreground">
          {info.masked} won&apos;t get these emails from Spiral NY again. If you write to us, we&apos;ll still answer.
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className="brand-underline mb-3 text-xl font-bold">Unsubscribe?</h1>
      <p className="mb-5 text-sm text-muted-foreground">
        Stop Spiral NY&apos;s automatic and marketing emails to <span className="font-semibold text-foreground">{info.masked}</span>.
      </p>
      <form method="post" action={`/api/unsubscribe/${encodeURIComponent(token)}`}>
        <input type="hidden" name="from" value="page" />
        <button
          type="submit"
          className="inline-flex h-11 w-full items-center justify-center rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Unsubscribe
        </button>
      </form>
    </>
  );
}
