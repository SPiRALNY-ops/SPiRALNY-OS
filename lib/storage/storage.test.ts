/**
 * File storage: the local driver keeps bytes under files/<uuid> only; the Supabase driver makes its
 * private bucket once, sends the secret key on the apikey header only (never Authorization), reads
 * through the authenticated route, and reads Storage's real error code from the body.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileKey, localStorageAt, supabaseStorage } from "./index";

const KEY = fileKey("0f8fad5b-d9cb-469f-a165-70867728950e");

describe("storage", () => {
  it("local: put, get, remove; nothing outside files/<uuid>", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spiral-files-"));
    try {
      const s = localStorageAt(dir);
      await s.put(KEY, Uint8Array.from([1, 2, 3]), "image/png");
      expect(Array.from((await s.get(KEY))!)).toEqual([1, 2, 3]);
      await s.remove(KEY);
      expect(await s.get(KEY)).toBeNull();
      await expect(s.put("../../etc/passwd", Uint8Array.from([1]), "text/plain")).rejects.toThrow("Not a storage key");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Supabase: private bucket once, apikey header only, authenticated reads, codes from the body", async () => {
    const calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] = [];
    const objects = new Map<string, Uint8Array>();
    const fetchFn = (async (url: string, init: RequestInit = {}) => {
      const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      calls.push({ method: init.method ?? "GET", url, headers, body: typeof init.body === "string" ? init.body : undefined });
      const path = url.replace("https://p.supabase.co/storage/v1", "");
      if (path === "/bucket") return Response.json(calls.filter((c) => c.url.endsWith("/bucket")).length > 1 ? { statusCode: "409", code: "BucketAlreadyExists" } : { name: "spiral-files" }, { status: calls.filter((c) => c.url.endsWith("/bucket")).length > 1 ? 400 : 200 });
      const key = path.replace(/^\/object\/(authenticated\/)?spiral-files\//, "");
      if (init.method === "POST") {
        objects.set(key, new Uint8Array(init.body as Buffer));
        return Response.json({ Key: `spiral-files/${key}` });
      }
      if (init.method === "DELETE") {
        objects.delete(key);
        return Response.json({ message: "Successfully deleted" });
      }
      const o = objects.get(key);
      return o ? new Response(Buffer.from(o)) : Response.json({ statusCode: "404", code: "NoSuchKey" }, { status: 400 });
    }) as typeof fetch;
    const s = supabaseStorage(fetchFn, { url: "https://p.supabase.co/", secretKey: "sb_secret_test", bucket: "spiral-files" });
    expect(s.kind).toBe("supabase");
    await s.put(KEY, Uint8Array.from([9, 8]), "image/jpeg");
    await s.put(fileKey("1f8fad5b-d9cb-469f-a165-70867728950e"), Uint8Array.from([7]), "image/jpeg");
    expect(calls.filter((c) => c.url.endsWith("/bucket"))).toHaveLength(1);
    expect(JSON.parse(calls[0].body!)).toEqual({ id: "spiral-files", name: "spiral-files", public: false, file_size_limit: "50MB" });
    for (const c of calls) {
      expect(c.headers.apikey).toBe("sb_secret_test");
      expect(c.headers.authorization).toBeUndefined();
    }
    expect(calls[1]).toMatchObject({ method: "POST", url: `https://p.supabase.co/storage/v1/object/spiral-files/${KEY}`, headers: { "content-type": "image/jpeg", "x-upsert": "true" } });
    expect(Array.from((await s.get(KEY))!)).toEqual([9, 8]);
    expect(calls.at(-1)!.url).toBe(`https://p.supabase.co/storage/v1/object/authenticated/spiral-files/${KEY}`);
    await s.remove(KEY);
    expect(await s.get(KEY)).toBeNull();
  });
});
