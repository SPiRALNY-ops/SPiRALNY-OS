import { describe, expect, it } from "vitest";
import { safeNext } from "./next-path";

describe("where to go after signing in", () => {
  it("follows a path on this site, query and hash kept", () => {
    expect(safeNext("/leads/abc?show=unread#x", "team")).toBe("/leads/abc?show=unread#x");
    expect(safeNext("/settings/sending")).toBe("/settings/sending");
  });

  it("goes home with nothing asked for, or just /", () => {
    expect(safeNext(undefined, "team")).toBe("/leads");
    expect(safeNext("/", "owner")).toBe("/analytics");
  });

  it("never leaves the site", () => {
    for (const bad of ["//evil.example", "/\\evil.example", "/\\/evil.example", "https://evil.example", "/\t/evil.example", "/%0a/evil", "evil.example", "/x\u0000"])
      expect(safeNext(bad, "team"), bad).toMatch(/^\/(leads|%0a\/evil)$/);
  });
});
