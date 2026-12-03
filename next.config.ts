import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Railway runs the standalone server (see Dockerfile).
  output: "standalone",
  // One id per build (fixed when `next build` runs; `railway up` has no git SHA to use). A page left
  // open across a deploy then reloads on its next navigation instead of calling the old build's
  // Server Actions (Leads' buttons), which the new server no longer knows.
  deploymentId: process.env.NEXT_DEPLOYMENT_ID || `build-${Date.now().toString(36)}`,
  // Dev-only badge: keep it off the sidebar's user menu (bottom left).
  devIndicators: { position: "bottom-right" },
  experimental: {
    // Off: on Next 16.4.6, with the saved Turbopack dev cache on, some `next dev`
    // restarts left pages reloading themselves in a loop (every HMR subscription
    // answered "restart"); with it off, restarts were clean. Costs a few seconds
    // of cold compile per dev start. Production builds are unaffected.
    turbopackFileSystemCacheForDev: false,
  },
  cacheComponents: true,
  // Analytics keeps each page's numbers and rendered HTML in memory, per range, for the day
  // (see lib/analytics/index.ts). The default 50 MB would evict them silently; /api/cron/warm
  // reports heap use so this can be checked against the real figure.
  cacheMaxMemorySize: 256 * 1024 * 1024,
  partialPrefetching: true,
  // Embedded Postgres for local development ships a WASM build; keep it out of the bundle.
  serverExternalPackages: ["@electric-sql/pglite"],
  async redirects() {
    return [
      { source: "/", destination: "/analytics", permanent: false },
      // Team alerts sent before the Inbox was folded into Leads link to /inbox/<id>; the lead's page has it all now.
      { source: "/inbox/:id", destination: "/leads/:id", permanent: false },
    ];
  },
  // No page of Spiral OS may be shown inside another site's frame (clickjacking), browsers must
  // not guess file types, and links out don't carry the full address of the page they came from.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      // Public forms are embedded on spiralny.com (and only there). The later rule wins for /f/;
      // browsers ignore X-Frame-Options when frame-ancestors is set.
      {
        source: "/f/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self' https://spiralny.com https://www.spiralny.com" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
