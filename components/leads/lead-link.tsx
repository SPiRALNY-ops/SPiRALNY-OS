"use client";

import Link from "next/link";
import { markOpened } from "./board-memory";

/** A link to a lead from the board or the list, noting it was opened from there (so "← Leads" goes Back). */
export function LeadLink({ id, className, children, title }: { id: string; className?: string; children: React.ReactNode; title?: string }) {
  return (
    <Link href={`/leads/${id}`} title={title} className={className} onClick={() => markOpened(id)}>
      {children}
    </Link>
  );
}
