/**
 * Photos sent through a form: the type is read from the bytes (never the browser's say-so), and
 * only what draws the picture is kept: everything else (EXIF with GPS, XMP, IPTC, C2PA manifests,
 * comments, text, thumbnails, chunks nobody has named yet) is dropped before the file is kept. A
 * JPEG keeps its orientation, written back as a minimal EXIF block, so a phone portrait doesn't
 * arrive on its side.
 *   JPEG: ITU T.81 markers; EXIF 2.3 (CIPA DC-008) APP1 / TIFF 6.0 IFD0 Orientation (tag 0x0112).
 *     Of the APPn segments only JFIF (APP0), an ICC profile (APP2) and Adobe (APP14) stay.
 *   PNG: ISO/IEC 15948 (3rd edition) chunks: the critical ones and the colour and size ones stay.
 *   WebP: Google's container spec (RIFF): image, alpha, animation and ICC chunks stay; VP8X's EXIF
 *     and XMP flags (0x08, 0x04) are cleared.
 */
export type PhotoType = "image/jpeg" | "image/png" | "image/webp";

export function sniff(b: Uint8Array): PhotoType | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return "image/png";
  if (b.length > 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "image/webp";
  return null;
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

export class PhotoError extends Error {}

/** The same picture without its metadata. Throws PhotoError when the file isn't a picture it can read. */
export function stripMetadata(bytes: Uint8Array): { bytes: Uint8Array; type: PhotoType } {
  const type = sniff(bytes);
  if (type === "image/jpeg") return { bytes: stripJpeg(bytes), type };
  if (type === "image/png") return { bytes: stripPng(bytes), type };
  if (type === "image/webp") return { bytes: stripWebp(bytes), type };
  throw new PhotoError("Not a JPEG, PNG or WebP picture.");
}

// ---- JPEG ------------------------------------------------------------------------------------

/**
 * Kept before the image data: tables and the frame, and of the application segments only APP0 as
 * JFIF (not JFXX, which carries a thumbnail that can be a whole JPEG with its own EXIF), APP2 as an
 * ICC colour profile (APP2 also carries MPF, a second embedded picture) and APP14 as Adobe colour.
 */
const isIcc = (seg: Uint8Array) => ascii(seg, 4, 12) === "ICC_PROFILE\0";
function keepJpegSegment(marker: number, seg: Uint8Array): boolean {
  if (marker === 0xfe) return false; // a comment
  if (marker < 0xe0 || marker > 0xef) return true; // tables, the frame, restart interval
  if (marker === 0xe0) return ascii(seg, 4, 5) === "JFIF\0";
  if (marker === 0xe2) return isIcc(seg);
  if (marker === 0xee) return ascii(seg, 4, 5) === "Adobe";
  return false;
}

function stripJpeg(b: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let orientation: number | null = null;
  let i = 2;
  let wroteExif = false;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new PhotoError("A damaged JPEG.");
    let marker = b[i + 1];
    // Fill bytes (FF FF …) before a marker.
    while (marker === 0xff && i + 2 < b.length) {
      i++;
      marker = b[i + 1];
    }
    if (marker === 0xda || marker === 0xd9) {
      if (orientation && orientation !== 1 && !wroteExif) out.push(minimalExif(orientation));
      return concat([...out, ...imageData(b, i)]);
    }
    if (marker >= 0xd0 && marker <= 0xd7) throw new PhotoError("A damaged JPEG.");
    if (i + 4 > b.length) throw new PhotoError("A damaged JPEG.");
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) throw new PhotoError("A damaged JPEG.");
    const seg = b.subarray(i, i + 2 + len);
    if (marker === 0xe1 && ascii(seg, 4, 6) === "Exif\0\0") orientation ??= readOrientation(seg.subarray(10));
    if (keepJpegSegment(marker, seg)) {
      // The orientation goes right after JFIF (APP0), where EXIF readers look for it.
      if (marker !== 0xe0 && !wroteExif && orientation && orientation !== 1) {
        out.push(minimalExif(orientation));
        wroteExif = true;
      }
      out.push(seg);
    }
    i += 2 + len;
  }
  throw new PhotoError("A damaged JPEG.");
}

/**
 * From the first scan to the end of the image: the scans and the tables between them (a progressive
 * JPEG has several), never a metadata segment slipped between them, and nothing after the end
 * marker (where files can hide whole other files).
 */
function imageData(b: Uint8Array, start: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  const damaged = () => new PhotoError("A damaged JPEG.");
  let j = start;
  for (;;) {
    const m = b[j + 1];
    if (m === 0xd9) {
      out.push(b.subarray(j, j + 2));
      return out;
    }
    if (j + 4 > b.length) throw damaged();
    const len = (b[j + 2] << 8) | b[j + 3];
    if (len < 2 || j + 2 + len > b.length) throw damaged();
    let end = j + 2 + len;
    if (m === 0xda) {
      // The entropy-coded data runs to the next marker: FF 00 is a stuffed byte, FF D0–D7 a restart.
      while (end < b.length) {
        if (b[end] !== 0xff) end++;
        else if (b[end + 1] === 0x00 || (b[end + 1] >= 0xd0 && b[end + 1] <= 0xd7)) end += 2;
        else if (b[end + 1] === 0xff) end++;
        else break;
      }
      if (end >= b.length) {
        // No end marker (a cut-off file): keep what's there and close it.
        out.push(b.subarray(j), Uint8Array.from([0xff, 0xd9]));
        return out;
      }
    }
    const metadata = (m >= 0xe0 && m <= 0xef) || m === 0xfe;
    if (!metadata) out.push(b.subarray(j, end));
    j = end;
    if (b[j] !== 0xff) throw damaged();
  }
}

/** Orientation (1–8) from a TIFF block, or null. */
export function readOrientation(t: Uint8Array): number | null {
  if (t.length < 8) return null;
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const u16 = (o: number) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 0x1000000 : t[o] * 0x1000000 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
  const ifd = u32(4);
  if (ifd + 2 > t.length) return null;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > t.length) return null;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** APP1 "Exif" with one IFD0 entry: Orientation. Big-endian TIFF. */
function minimalExif(orientation: number): Uint8Array {
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const body = [...Buffer.from("Exif\0\0", "latin1"), ...tiff];
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

// ---- PNG -------------------------------------------------------------------------------------

/** What draws the picture: critical chunks, colour, transparency, pixel size, and APNG frames. */
const KEEP_PNG = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "cICP", "mDCV", "cLLI", "bKGD", "pHYs", "acTL", "fcTL", "fdAT"]);

function stripPng(b: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) throw new PhotoError("A damaged PNG.");
    if (KEEP_PNG.has(type)) out.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(out);
  }
  throw new PhotoError("A damaged PNG.");
}

// ---- WebP ------------------------------------------------------------------------------------

/** The image (lossy or lossless), its alpha, animation and ICC profile: nothing else. */
const KEEP_WEBP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);

function stripWebp(b: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let i = 12;
  const riffEnd = Math.min(b.length, 8 + readLe32(b, 4));
  while (i + 8 <= riffEnd) {
    const fourcc = ascii(b, i, 4);
    const size = readLe32(b, i + 4);
    const end = i + 8 + size + (size % 2);
    if (i + 8 + size > b.length) throw new PhotoError("A damaged WebP.");
    if (KEEP_WEBP.has(fourcc)) {
      const chunk = Uint8Array.from(b.subarray(i, Math.min(end, b.length)));
      if (fourcc === "VP8X" && size >= 1) chunk[8] &= ~(0x08 | 0x04);
      chunks.push(chunk);
    }
    i = end;
  }
  const body = concat(chunks);
  const head = new Uint8Array(12);
  head.set(Buffer.from("RIFF", "latin1"), 0);
  writeLe32(head, 4, body.length + 4);
  head.set(Buffer.from("WEBP", "latin1"), 8);
  return concat([head, body]);
}

const readLe32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
function writeLe32(b: Uint8Array, o: number, v: number) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
