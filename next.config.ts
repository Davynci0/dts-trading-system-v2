import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    // one id per build, the same in the server and the browser code: a page left open while a new
    // version goes live sees a different id from /api/analysis and reloads itself (components/Dashboard.tsx)
    APP_BUILD: process.env.VERCEL_GIT_COMMIT_SHA || String(Date.now()),
  },
  // the service worker (public/sw.js) must never be served from a cache, or a phone keeps an old alarm handler
  async headers() {
    return [{ source: "/sw.js", headers: [{ key: "Content-Type", value: "application/javascript; charset=utf-8" }, { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] }];
  },
};

export default nextConfig;
