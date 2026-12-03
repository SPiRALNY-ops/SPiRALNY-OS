import { describe, expect, it } from "vitest";
import { chipName, fieldToken, linkToken, tokenize } from "./tokens";

describe("the chip editor's pieces", () => {
  it("splits words, fields and links, and joins back to exactly the same text", () => {
    const value = "👋 Hi, {{first_name|there}}!\n\n[Click Here to Create Your Account]({{onboarding_link}})\n\nSee [our site](https://spiralny.com/) or {{contact.email}}.";
    const parts = tokenize(value, { links: true });
    expect(parts.map((p) => (p.type === "text" ? p.text : p.raw)).join("")).toBe(value);
    expect(parts.filter((p) => p.type !== "text").map((p) => [p.type, p.type === "field" ? p.key : p.type === "link" ? p.href : ""])).toEqual([
      ["field", "first_name"],
      ["link", "{{onboarding_link}}"],
      ["link", "https://spiralny.com/"],
      ["field", "contact.email"],
    ]);
    // A link alone on its line becomes a button; one inside a sentence doesn't.
    expect(parts.filter((p) => p.type === "link").map((p) => p.type === "link" && p.ownLine)).toEqual([true, false]);
    for (const p of parts) expect(value.slice(p.start, p.end)).toBe(p.type === "text" ? p.text : p.raw);
  });

  it("reads fallbacks: none, empty, or words", () => {
    const fields = tokenize("{{first_name}} {{last_name|}} {{plan|SPiRALNY}}", { links: false }).filter((p) => p.type === "field");
    expect(fields.map((f) => f.type === "field" && f.fallback)).toEqual([null, "", "SPiRALNY"]);
  });

  it("leaves link syntax as words where links aren't allowed (texts, subjects)", () => {
    expect(tokenize("[a](https://x.com) {{plan}}", { links: false }).map((p) => p.type)).toEqual(["text", "field"]);
  });

  it("writes fields and links back the way the senders read them", () => {
    expect(fieldToken("first_name", "there")).toBe("{{first_name|there}}");
    expect(fieldToken("last_name", "")).toBe("{{last_name|}}");
    expect(fieldToken("plan", null)).toBe("{{plan}}");
    expect(fieldToken("plan", "a {b}")).toBe("{{plan|a b}}");
    expect(linkToken("Book [now]\n", "https://cal.com/x")).toBe("[Book  now](https://cal.com/x)");
    expect(linkToken("  ", "https://x.com")).toBe("[Link](https://x.com)");
    expect([chipName("first_name"), chipName("contact.first_name"), chipName("onboarding_link"), chipName("frist_name")]).toEqual(["First name", "First name", "Welcome form link", null]);
  });
});
