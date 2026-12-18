import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

describe("the server's settings", () => {
  it("reads a channel's sending ceiling in Settings' words too, and a typo holds messages instead of stopping the app", () => {
    const modes = (v: string | undefined) => {
      const e = parseEnv({ SENDING_MODE_EMAIL: v, SENDING_MODE_SMS: v });
      return [e.SENDING_MODE_EMAIL, e.SENDING_MODE_SMS];
    };
    expect(modes(undefined)).toEqual(["outbox", "outbox"]);
    expect(modes("live")).toEqual(["live", "live"]);
    expect(modes(" Allowlist ")).toEqual(["allowlist", "allowlist"]);
    expect(modes("on")).toEqual(["live", "live"]);
    expect(modes("Test")).toEqual(["allowlist", "allowlist"]);
    expect(modes("off")).toEqual(["outbox", "outbox"]);
    expect(modes("lvie")).toEqual(["outbox", "outbox"]);
    expect(modes("")).toEqual(["outbox", "outbox"]);
  });

  it("still refuses settings that can't work, so the health check fails before a broken deploy takes over", () => {
    expect(() => parseEnv({ NODE_ENV: "staging" })).toThrow(/Invalid environment: NODE_ENV/);
  });
});
