import type { Metadata } from "next";
import { NotHere } from "@/components/shell/not-here";

export const metadata: Metadata = { title: "Not found" };

/** A Spiral OS address that doesn't exist, inside the sidebar (so the way on is right there). */
export default function NotFound() {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <NotHere />
    </div>
  );
}
