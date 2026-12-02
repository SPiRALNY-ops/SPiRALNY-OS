"use client";

import { useRef, useState } from "react";

/**
 * An automation's email as a lead gets it, in a sandboxed frame: no script can run in it, its links
 * open in a new tab (so buttons can be checked), and it stays white in dark mode (emails are made for
 * white). The HTML comes from lib/automations/preview.ts (blanks drawn as labelled boxes).
 */
export function EmailPreview({ html, title = "The email as a lead gets it" }: { html: string; title?: string }) {
  const [height, setHeight] = useState(480);
  const frame = useRef<HTMLIFrameElement>(null);
  const csp = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
  const doc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">`);
  return (
    <iframe
      ref={frame}
      title={title}
      // No allow-scripts: nothing in it can run. allow-same-origin only lets this page measure its height.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={doc}
      onLoad={() => {
        const h = frame.current?.contentDocument?.documentElement.scrollHeight;
        if (h) setHeight(Math.min(h + 2, 1600));
      }}
      style={{ height }}
      className="w-full rounded-lg border bg-white"
    />
  );
}
