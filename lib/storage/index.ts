/**
 * Where Spiral OS keeps file contents (photos from Welcome forms and HighLevel, call recordings,
 * attachments). spiral.files holds the record; this holds the bytes, under a key Spiral OS makes up
 * itself ("files/<uuid>"), never one taken from a file name.
 *
 * Locally (and in tests) the bytes go to .data/files, beside the embedded database. In production
 * they go to a private Supabase Storage bucket (supabaseStorage below) once SUPABASE_SECRET_KEY is
 * set; without it `storageFromEnv()` is null and callers say the copy is waiting, rather than
 * writing to a server disk that a deploy wipes.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export type Storage = {
  kind: "local" | "supabase";
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array<ArrayBuffer> | null>;
  remove(key: string): Promise<void>;
};

const KEY = /^files\/[0-9a-f-]{36}$/;

/** A new storage key for a file id. */
export const fileKey = (id: string) => `files/${id}`;

function check(key: string) {
  if (!KEY.test(key)) throw new Error(`Not a storage key: ${key}`);
}

export function localStorageAt(root: string): Storage {
  const base = resolve(root);
  const path = (key: string) => {
    check(key);
    return join(base, ...key.split("/"));
  };
  return {
    kind: "local",
    async put(key, bytes) {
      const p = path(key);
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, bytes);
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(path(key)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    },
    async remove(key) {
      await rm(path(key), { force: true });
    },
  };
}

/**
 * A private Supabase Storage bucket (Storage API; supabase.github.io/storage/api.json):
 *  - POST   /storage/v1/object/{bucket}/{key}  (x-upsert "true": a retried upload of the same new
 *    key just replaces it; keys are never reused for other files)
 *  - GET    /storage/v1/object/authenticated/{bucket}/{key}
 *  - DELETE /storage/v1/object/{bucket}/{key}
 *  - POST   /storage/v1/bucket  {name, id, public: false, file_size_limit} once, before the first upload.
 * The secret key goes in the apikey header only ("Send publishable and secret keys on the apikey
 * header, not on Authorization: Bearer", supabase.com/docs/guides/api/api-keys). Storage answers
 * every 4xx as HTTP 400 with the real code in the body ("NoSuchKey", "BucketAlreadyExists").
 */
export function supabaseStorage(fetchFn: typeof fetch, cfg: { url: string; secretKey: string; bucket: string }): Storage {
  const base = `${cfg.url.replace(/\/$/, "")}/storage/v1`;
  const headers = { apikey: cfg.secretKey };
  const code = async (res: Response) => ((await res.json().catch(() => ({}))) as { code?: string }).code ?? "";
  let bucketReady: Promise<void> | null = null;
  const ensureBucket = () =>
    (bucketReady ??= (async () => {
      const res = await fetchFn(`${base}/bucket`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: cfg.bucket, name: cfg.bucket, public: false, file_size_limit: "50MB" }),
      });
      if (!res.ok && (await code(res)) !== "BucketAlreadyExists") {
        bucketReady = null;
        throw new Error(`Supabase Storage couldn't make the "${cfg.bucket}" bucket (HTTP ${res.status}).`);
      }
    })());
  const object = (key: string, authenticated = false) => {
    check(key);
    return `${base}/object/${authenticated ? "authenticated/" : ""}${encodeURIComponent(cfg.bucket)}/${key}`;
  };
  return {
    kind: "supabase",
    async put(key, bytes, contentType) {
      await ensureBucket();
      const res = await fetchFn(object(key), {
        method: "POST",
        headers: { ...headers, "content-type": contentType, "x-upsert": "true", "cache-control": "max-age=31536000" },
        body: Buffer.from(bytes),
      });
      if (!res.ok) throw new Error(`Supabase Storage refused the upload (${(await code(res)) || `HTTP ${res.status}`}).`);
    },
    async get(key) {
      const res = await fetchFn(object(key, true), { headers });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      if ((await code(res)) === "NoSuchKey") return null;
      throw new Error(`Supabase Storage couldn't read a file (HTTP ${res.status}).`);
    },
    async remove(key) {
      const res = await fetchFn(object(key), { method: "DELETE", headers });
      if (!res.ok && (await code(res)) !== "NoSuchKey") throw new Error(`Supabase Storage couldn't delete a file (HTTP ${res.status}).`);
    },
  };
}

const holder = globalThis as unknown as { __spiralStorage?: { id: string; storage: Storage } };

/** The storage this server uses: Supabase Storage in production (when its secret key is set), local files otherwise. */
export function storageFromEnv(): Storage | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (url && secretKey) {
    const bucket = process.env.STORAGE_BUCKET || "spiral-files";
    const id = `${url}|${bucket}`;
    if (holder.__spiralStorage?.id !== id) holder.__spiralStorage = { id, storage: supabaseStorage(fetch, { url, secretKey, bucket }) };
    return holder.__spiralStorage.storage;
  }
  if (process.env.NODE_ENV === "production") return null;
  return localStorageAt(process.env.FILES_DIR || join(process.cwd(), ".data", "files"));
}
