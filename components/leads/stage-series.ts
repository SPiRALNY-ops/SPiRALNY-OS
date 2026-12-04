import type { CSSProperties } from "react";
import type { Stage } from "@/lib/leads/types";

/**
 * A fixed colour per open stage, in board order. Validated with the dataviz script on #252526
 * (the band), #ffffff and #1f1f20: orange → blue → aqua → violet passes colour-blind and
 * normal-vision separation (violet beside blue fails, so violet comes after aqua). Aqua is under
 * 3:1 on white, so a stage colour always sits beside its name. Closed stages carry no colour.
 */
export const STAGE_COLORS: Partial<Record<Stage, string>> = {
  new: "var(--chart-1)",
  contacted: "var(--chart-2)",
  thinking: "var(--chart-3)",
  getting_license: "var(--chart-4)",
};

/**
 * The marker beside a stage's name everywhere it's listed (the board's columns, the list, the lead's
 * header, "Move to…", Find), as the dot's style. New is a hollow slate ring: orange is the unread
 * dot's, so an orange New would make every new lead look unread. The other open stages keep their
 * series colour; the closed ones are plain filled dots (ink for Signed, grey for Not interested).
 */
export const STAGE_MARKS: Record<Stage, CSSProperties> = {
  new: { boxShadow: "inset 0 0 0 2px var(--chart-slate)" },
  contacted: { background: "var(--chart-2)" },
  thinking: { background: "var(--chart-3)" },
  getting_license: { background: "var(--chart-4)" },
  signed: { background: "var(--foreground)" },
  not_interested: { background: "var(--muted-foreground)" },
};
