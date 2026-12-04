"use client";

import { useEffect } from "react";

/**
 * The last resort, when even the root layout failed: its own document (no app styles reach it), in
 * plain words and the brand's charcoal, light or dark as the device is.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", colorScheme: "light dark" }}>
        <title>Something went wrong · Spiral OS</title>
        <main style={{ maxWidth: 560, margin: "0 auto", padding: 32 }}>
          <h1 style={{ fontSize: 20 }}>Something went wrong</h1>
          <p style={{ lineHeight: 1.5 }}>Spiral OS couldn&apos;t load. Nothing you saved is lost. Try again, and if it keeps happening, tell OpsLabs.</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ marginTop: 8, padding: "10px 20px", borderRadius: 999, border: 0, background: "#252526", color: "#fff", font: "inherit", fontWeight: 600, cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
