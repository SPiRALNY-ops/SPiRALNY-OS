import { describe, expect, it } from "vitest";
import { downloadHeaders, fileResponse } from "./message-files";

const bytes = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 256));
const ask = (range?: string) => fileResponse(new Request("http://x/f", range ? { headers: { range } } : {}), bytes, downloadHeaders("call.mp3", "audio/mpeg"));

describe("a recording as a response", () => {
  it("sends the whole file, saying a range may be asked for", async () => {
    const r = ask();
    expect(r.status).toBe(200);
    expect(r.headers.get("accept-ranges")).toBe("bytes");
    expect(r.headers.get("content-length")).toBe("1000");
    expect(r.headers.get("content-security-policy")).toBe("sandbox");
    expect((await r.arrayBuffer()).byteLength).toBe(1000);
  });

  it("answers the ranges Safari asks for: the first bytes, from a point to the end, and the last bytes", async () => {
    const first = ask("bytes=0-1");
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe("bytes 0-1/1000");
    expect([...new Uint8Array(await first.arrayBuffer())]).toEqual([0, 1]);

    const rest = ask("bytes=998-");
    expect(rest.headers.get("content-range")).toBe("bytes 998-999/1000");
    expect([...new Uint8Array(await rest.arrayBuffer())]).toEqual([998 % 256, 999 % 256]);

    const last = ask("bytes=-3");
    expect(last.headers.get("content-range")).toBe("bytes 997-999/1000");
    expect(last.headers.get("content-length")).toBe("3");

    const past = ask("bytes=990-5000");
    expect(past.headers.get("content-range")).toBe("bytes 990-999/1000");
  });

  it("refuses a range past the end, and sends everything for a list of ranges or nonsense", async () => {
    const r = ask("bytes=1000-1001");
    expect(r.status).toBe(416);
    expect(r.headers.get("content-range")).toBe("bytes */1000");
    expect(ask("bytes=0-1,5-6").status).toBe(200);
    expect(ask("pages=1-2").status).toBe(200);
    expect(ask("bytes=-").status).toBe(200);
  });
});
