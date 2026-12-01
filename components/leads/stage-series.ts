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
