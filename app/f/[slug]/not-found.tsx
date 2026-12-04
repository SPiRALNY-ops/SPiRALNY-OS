import Image from "next/image";

/**
 * A form address that isn't one (an old link, a renamed form). People reach /f/… from spiralny.com
 * and from emails, so this is Spiral NY's light form card, never the team's own "page isn't here".
 */
export default function FormNotFound() {
  return (
    <main className="force-light min-h-svh">
      <div className="flex min-h-svh items-start justify-center px-4 py-8 sm:items-center sm:py-12">
        <div className="w-full max-w-xl overflow-hidden rounded-2xl border bg-card shadow-sm">
          <div className="flex justify-center bg-sidebar px-6 py-6">
            <Image src="/brand/spiralny-logo@2x.png" alt="SPiRALNY Real Estate" width={180} height={61} loading="eager" sizes="180px" style={{ width: 180, height: 61, objectFit: "contain" }} />
          </div>
          <div className="flex flex-col gap-2 p-5 py-8 text-center sm:p-8" role="status">
            <h1 className="text-xl font-bold">This form isn&apos;t available</h1>
            <p className="text-muted-foreground">
              The link may be old. Visit{" "}
              <a href="https://spiralny.com/" className="font-semibold text-foreground underline underline-offset-4">
                spiralny.com
              </a>{" "}
              or email{" "}
              <a href="mailto:info@spiralny.com" className="font-semibold text-foreground underline underline-offset-4">
                info@spiralny.com
              </a>
              .
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
