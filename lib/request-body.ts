/**
 * Reading a request body with a ceiling. `request.formData()` and `.json()` read everything they're
 * sent, and a chunked upload has no Content-Length to check first, so the public endpoints (forms,
 * Twilio's webhooks, unsubscribe, Zapier) read through these instead: the stream is counted as it
 * arrives and dropped the moment it passes the limit.
 */

/** The body's bytes, or null once it is (or says it is) larger than `max`. */
export async function readBody(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** The body as form data (multipart or URL-encoded), "too-large", or "unreadable". */
export async function readForm(request: Request, max: number): Promise<FormData | "too-large" | "unreadable"> {
  const body = await readBody(request, max);
  if (!body) return "too-large";
  try {
    return await new Response(body, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
  } catch {
    return "unreadable";
  }
}

/** The body as JSON (`{ value }`), "too-large", or "unreadable". */
export async function readJson(request: Request, max: number): Promise<{ value: unknown } | "too-large" | "unreadable"> {
  const body = await readBody(request, max);
  if (!body) return "too-large";
  try {
    return { value: JSON.parse(new TextDecoder().decode(body)) };
  } catch {
    return "unreadable";
  }
}
