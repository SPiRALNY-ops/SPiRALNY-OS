/**
 * Where Spiral OS keeps file contents (a professional photo copied from HighLevel, later uploads
 * and recordings). spiral.files holds the record; this holds the bytes, under a key Spiral OS
 * makes up itself ("files/<uuid>"), never one taken from a file name.
 *
 * Locally (and in tests) the bytes go to .data/files, beside the embedded database. Production
 * needs Supabase Storage, which is added when Spiral OS is deployed with it; until then
 * `storageFromEnv()` is null there and callers say the copy is waiting, rather than writing to a
 * server disk that a deploy wipes.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export type Storage = {
  kind: "local";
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

/** The storage this server uses, or null when none is set up (production, until Supabase Storage). */
export function storageFromEnv(): Storage | null {
  if (process.env.NODE_ENV === "production") return null;
  return localStorageAt(process.env.FILES_DIR || join(process.cwd(), ".data", "files"));
}
