/**
 * Review round 4: a step summary clipped at 89 UTF-16 units cut an emoji in half, leaving a lone
 * surrogate that draws as a broken box in the builder, Try it and a lead's Automations panel.
 */
import { describe, expect, it } from "vitest";
import { describeStep } from "@/lib/automations/describe";

describe("describeStep text clip", () => {
  it("never cuts an emoji in half (no lone surrogate in what the builder and lead record show)", () => {
    // 88 letters, then an emoji whose two UTF-16 halves sit at positions 88 and 89: the cut at 89 splits it.
    const body = `${"a".repeat(88)}😀 and the rest of a long text that goes past the cut`;
    const text = describeStep({ id: "s1", type: "text", body, quietHours: "defer", maxLateMinutes: 60 } as never).text;
    expect(text.isWellFormed()).toBe(true);
  });
});
