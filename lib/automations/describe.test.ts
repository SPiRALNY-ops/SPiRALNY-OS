/**
 * Steps in words: merge fields stay in their {{…}} form for the chips (`StepWords`), and a long text
 * is shortened by what it reads like, never through the middle of a field.
 */
import { describe, expect, it } from "vitest";
import { tokenize } from "@/lib/tokens";
import { describeStep, fieldName } from "./describe";

const text = (body: string) => describeStep({ id: "t", type: "text", body, maxLateMinutes: 60, quietHours: "defer" }).text;

describe("steps in words", () => {
  it("keeps an email's fields for the chips", () => {
    const words = describeStep({ id: "e", type: "email", subject: "Welcome, {{first_name|there}}!", body: "Hi", maxLateMinutes: 60 }).text;
    expect(words).toBe("Email “Welcome, {{first_name|there}}!”");
    expect(words).not.toContain("[first name]");
  });

  it("names a field as its chip does, HighLevel's spellings too", () => {
    expect(fieldName("first_name")).toBe("First name");
    expect(fieldName("contact.firstname")).toBe("First name");
    expect(fieldName("appointment_time")).toBe("Meeting time");
    expect(fieldName("some_custom_thing")).toBe("some_custom_thing");
  });

  it("leaves a text of 90 characters or fewer (as read) whole", () => {
    // 100 characters as typed, 87 as read ("{{first_name|there}}" reads "First name").
    const body = `Hi {{first_name|there}}, ${"a".repeat(74)}`;
    expect(text(body)).toBe(`Text “${body}”`);
  });

  it("shortens a long text without cutting a field in two", () => {
    const body = `${"a".repeat(84)} {{first_name|there}} and more words after it`;
    const words = text(body);
    expect(words).toBe(`Text “${"a".repeat(84)}…”`);
    // Whatever is left is whole fields and words: every {{ has its }}.
    expect(tokenize(words, { links: false }).every((p) => p.type !== "text" || !p.text.includes("{{"))).toBe(true);
    const kept = text(`${"a".repeat(70)} {{first_name}} ${"b".repeat(40)}`);
    expect(kept).toBe(`Text “${"a".repeat(70)} {{first_name}} ${"b".repeat(7)}…”`);
  });
});
