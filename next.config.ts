import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // ADR-019: every page renders per request (CSP nonces, tenant data). Revisit with per-tenant
  // cache keys when dashboard p95 needs it (tech debt TD8).
  cacheComponents: false,
  partialPrefetching: false,
  poweredByHeader: false,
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
