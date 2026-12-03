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
 * The marker beside a stage's name everywhere it's listed (the list, the lead's header, "Move to…"):
 * an open stage's colour, and a plain filled dot for the closed ones (ink for Signed, grey for Not
 * interested), so none reads as an empty tick box.
 */
export const STAGE_MARKS: Record<Stage, string> = {
  new: "var(--chart-1)",
  contacted: "var(--chart-2)",
  thinking: "var(--chart-3)",
  getting_license: "var(--chart-4)",
  signed: "var(--foreground)",
  not_interested: "var(--muted-foreground)",
};
