import { describe, expect, it } from "vitest";
import { readBody, readForm, readJson } from "./request-body";

/** A request whose body arrives in chunks with no Content-Length, as a chunked upload does. */
function chunked(parts: string[], type = "application/x-www-form-urlencoded") {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(enc.encode(p));
      c.close();
    },
  });
  return new Request("https://x.example/", { method: "POST", body: stream, headers: { "content-type": type }, duplex: "half" } as RequestInit);
}

describe("reading a body with a ceiling", () => {
  it("reads what fits", async () => {
    const form = await readForm(chunked(["a=1&", "b=two"]), 100);
    expect(form instanceof FormData && [form.get("a"), form.get("b")]).toEqual(["1", "two"]);
    expect(await readJson(chunked(['{"x":', "1}"], "application/json"), 100)).toEqual({ value: { x: 1 } });
  });

  it("stops a chunked body the moment it passes the limit", async () => {
    expect(await readBody(chunked(["a".repeat(60), "b".repeat(60)]), 100)).toBeNull();
    expect(await readForm(chunked(["a=".padEnd(200, "x")]), 100)).toBe("too-large");
  });

  it("refuses a declared length over the limit without reading", async () => {
    const r = new Request("https://x.example/", { method: "POST", body: "a=1", headers: { "content-length": "999999" } });
    expect(await readBody(r, 100)).toBeNull();
  });

  it("says when a body isn't what it claims", async () => {
    expect(await readJson(chunked(["{nope"], "application/json"), 100)).toBe("unreadable");
  });
});
