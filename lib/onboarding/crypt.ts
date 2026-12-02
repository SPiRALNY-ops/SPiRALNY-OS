/**
 * SHA-512 crypt ("$6$"), so an agent's chosen password reaches Google as a hash and never as text.
 * Google's users.insert takes it with hashFunction "crypt" ("Supports ... SHA-512 (hash prefix
 * $6$) ... If rounds are specified as part of the prefix, they must be 10,000 or fewer";
 * developers.google.com/workspace/admin/directory/reference/rest/v1/users). The algorithm is Ulrich
 * Drepper's specification, steps 1–22 (akkadia.org/drepper/SHA-crypt.txt), tested against its
 * seven SHA-512 vectors. The default 5,000 rounds are used, so no "rounds=" goes in the prefix.
 */
import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ROUNDS_DEFAULT = 5000;
const ROUNDS_MIN = 1000;
const ROUNDS_MAX = 999_999_999;

const sha512 = (...parts: Buffer[]) => {
  const h = createHash("sha512");
  for (const p of parts) h.update(p);
  return h.digest();
};

/** The first `len` bytes of the digest repeated (steps 16 and 20). */
function repeated(digest: Buffer, len: number): Buffer {
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = digest[i % 64];
  return out;
}

// Step 22: the byte order of the final base-64 encoding.
const ORDER = [
  [0, 21, 42], [22, 43, 1], [44, 2, 23], [3, 24, 45], [25, 46, 4], [47, 5, 26], [6, 27, 48], [28, 49, 7], [50, 8, 29], [9, 30, 51], [31, 52, 10],
  [53, 11, 32], [12, 33, 54], [34, 55, 13], [56, 14, 35], [15, 36, 57], [37, 58, 16], [59, 17, 38], [18, 39, 60], [40, 61, 19], [62, 20, 41],
];

/**
 * crypt(3) SHA-512 of `password` with `setting`: "$6$salt" or "$6$rounds=N$salt" (the salt is cut
 * to 16 bytes; rounds are clamped to 1,000–999,999,999 as the specification says).
 */
export function sha512Crypt(password: string, setting: string): string {
  if (!setting.startsWith("$6$")) throw new Error("Not a SHA-512 crypt setting.");
  let rest = setting.slice(3);
  let rounds = ROUNDS_DEFAULT;
  let customRounds = false;
  const r = /^rounds=(\d+)\$/.exec(rest);
  if (r) {
    rounds = Math.min(ROUNDS_MAX, Math.max(ROUNDS_MIN, Number(r[1])));
    customRounds = true;
    rest = rest.slice(r[0].length);
  }
  const end = rest.indexOf("$");
  const salt = Buffer.from(end >= 0 ? rest.slice(0, end) : rest, "utf8").subarray(0, 16);
  const key = Buffer.from(password, "utf8");

  // Steps 1–12.
  const b = sha512(key, salt, key);
  const a = createHash("sha512").update(key).update(salt);
  let n = key.length;
  for (; n > 64; n -= 64) a.update(b);
  a.update(b.subarray(0, n));
  for (let c = key.length; c > 0; c >>= 1) a.update(c & 1 ? b : key);
  let digest = a.digest();

  // Steps 13–20.
  const dp = createHash("sha512");
  for (let i = 0; i < key.length; i++) dp.update(key);
  const p = repeated(dp.digest(), key.length);
  const ds = createHash("sha512");
  for (let i = 0; i < 16 + digest[0]; i++) ds.update(salt);
  const s = repeated(ds.digest(), salt.length);

  // Step 21.
  for (let i = 0; i < rounds; i++) {
    const c = createHash("sha512");
    c.update(i & 1 ? p : digest);
    if (i % 3) c.update(s);
    if (i % 7) c.update(p);
    c.update(i & 1 ? digest : p);
    digest = c.digest();
  }

  // Step 22.
  let out = "";
  const encode = (b2: number, b1: number, b0: number, count: number) => {
    let w = (b2 << 16) | (b1 << 8) | b0;
    for (let i = 0; i < count; i++) {
      out += ALPHABET[w & 63];
      w >>= 6;
    }
  };
  for (const [x, y, z] of ORDER) encode(digest[x], digest[y], digest[z], 4);
  encode(0, 0, digest[63], 2);
  return `$6$${customRounds ? `rounds=${rounds}$` : ""}${salt.toString("utf8")}$${out}`;
}

/** A new hash for a password: 16 random salt characters, the default rounds. */
export function hashPassword(password: string): string {
  const bytes = randomBytes(16);
  const salt = Array.from(bytes, (x) => ALPHABET[x & 63]).join("");
  return sha512Crypt(password, `$6$${salt}`);
}
