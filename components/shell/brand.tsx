import Image from "next/image";
import Link from "next/link";

/**
 * The SPiRALNY logo exactly as spiralny.com shows it in its charcoal header bar (orange "SPiRAL",
 * grey "NY"), with the product name beside it: one short row at the top of the sidebar.
 */
export function BrandLogo({ width = 116, href = "/analytics", className }: { width?: number; href?: string; className?: string }) {
  const height = Math.round((width * 698) / 2048);
  return (
    <Link href={href} className={`flex items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring ${className ?? ""}`}>
      {/* An exact box, with the logo fitted inside: no sub-pixel stretch, no layout shift. */}
      <Image src="/brand/spiralny-logo@2x.png" alt="SPiRALNY Real Estate" width={width} height={height} loading="eager" style={{ width, height, objectFit: "contain" }} />
      <span className="border-l border-sidebar-border pl-2.5 text-[13px] font-semibold whitespace-nowrap text-sidebar-muted">Spiral OS</span>
    </Link>
  );
}

/** Logo for the phone header bar (charcoal, like the site's). */
export function BrandBar() {
  return (
    <Link href="/analytics" className="flex items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-ring">
      <Image src="/brand/spiralny-logo@2x.png" alt="SPiRALNY Real Estate" width={94} height={32} loading="eager" style={{ width: 94, height: 32, objectFit: "contain" }} />
      <span className="border-l border-sidebar-border pl-2.5 text-[13px] font-semibold text-sidebar-muted">
        Spiral OS
      </span>
    </Link>
  );
}

/** The lion alone, for the folded sidebar. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <Link href="/analytics" className={`rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring ${className ?? ""}`}>
      {/* The medallion is round: cropped to it, so no grey square sits on the charcoal bar. */}
      <Image src="/brand/lion-icon-192.png" alt="SPiRALNY Real Estate" width={36} height={36} loading="eager" className="rounded-full" style={{ width: 36, height: 36 }} />
    </Link>
  );
}
