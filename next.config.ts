import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // ADR-019: every page renders per request (CSP nonces, tenant data). Revisit with per-tenant
  // cache keys when dashboard p95 needs it (tech debt TD8).
  cacheComponents: false,
  partialPrefetching: false,
  poweredByHeader: false,
  // forbidden() and forbidden.tsx: a role without a page's permission gets a 403 page inside the
  // management shell (identity-and-access-09, AC14), not the 404 reserved for non-members.
  experimental: { authInterrupts: true },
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
