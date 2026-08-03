import path from "node:path";
import type { NextConfig } from "next";

// The repo root, one level up. The web app imports the CLI's lookup engine
// straight from ../src, so both of these must point there:
//   turbopack.root        — Turbopack refuses to resolve modules outside the
//                           project root; without it, ../src/scout.js won't resolve.
//   outputFileTracingRoot — the serverless bundle is traced from the project
//                           dir by default, so ../src and ../data would be
//                           silently omitted from the deployed function.
const repoRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  turbopack: { root: repoRoot },
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: {
    // Belt and braces: the TLD/WHOIS tables are imported as JSON, but pin them
    // explicitly so a tracing miss can't ship a function with an empty TLD set.
    "/api/scout": ["../data/*.json"],
  },
};

export default nextConfig;
