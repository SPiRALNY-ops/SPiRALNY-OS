"use client";

import { useEdgeFade } from "@/components/analytics/scroll-row";
import { cn } from "@/lib/utils";

/** A row that scrolls sideways on a phone, faded at the edge that hides more (as everywhere in Spiral OS). */
export function FadeNav({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  const [ref, fade] = useEdgeFade<HTMLElement>();
  return (
    <nav ref={ref} aria-label={label} className={cn(className, fade)}>
      {children}
    </nav>
  );
}
