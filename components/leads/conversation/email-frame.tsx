"use client";

import { useEffect, useRef, useState } from "react";
import { ImageIcon, Loader2 } from "lucide-react";

/**
 * An email exactly as it was sent, inside a sandboxed frame: no script in it can run, it can't
 * reach Spiral OS, and remote images (which tell the sender the email was opened) load only when
 * someone asks. Links open in a new tab. Emails are designed for white, so it stays white in dark mode.
 */
export function EmailFrame({ messageId, subject }: { messageId: string; subject: string | null }) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState(false);
  const [height, setHeight] = useState(160);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/leads/messages/${messageId}`, { signal: controller.signal })
      .then(async (res) => {
        if (res.status === 401) throw new Error("Sign in again to see this email.");
        if (!res.ok) throw new Error("This email couldn't be loaded.");
        setHtml(((await res.json()) as { html: string }).html);
      })
      .catch((e: Error) => {
        if (e.name !== "AbortError") setError(e.message);
      });
    return () => controller.abort();
  }, [messageId]);

  if (error) return <p className="text-sm text-bad">{error}</p>;
  if (html === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        Loading the email…
      </p>
    );
  }
  const csp = `default-src 'none'; img-src data: cid:${images ? " https: http:" : ""}; style-src 'unsafe-inline'; font-src data:`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>html,body{margin:0;background:#fff}body{padding:14px;font:14px/1.5 Arial,Helvetica,sans-serif;color:#252526;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;
  const hasRemoteImages = /<img[^>]+src=["']?https?:/i.test(html);

  return (
    <div className="flex flex-col gap-2">
      <iframe
        ref={frame}
        title={`The full email${subject ? `: ${subject}` : ""}`}
        // No allow-scripts: nothing in the email can run. allow-same-origin only lets this page measure its height.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc}
        onLoad={() => {
          const h = frame.current?.contentDocument?.documentElement.scrollHeight;
          if (h) setHeight(Math.min(h + 2, 900));
        }}
        style={{ height }}
        className="w-full rounded-lg border bg-white"
      />
      {hasRemoteImages && !images && (
        <button
          type="button"
          onClick={() => setImages(true)}
          className="inline-flex min-h-6 items-center gap-1.5 self-start text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ImageIcon aria-hidden className="size-3.5" />
          Show images (the sender can tell it was opened)
        </button>
      )}
    </div>
  );
}
