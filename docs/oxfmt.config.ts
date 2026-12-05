import { defineConfig } from "oxfmt";

import { fmtBase, skippedPaths } from "../oxfmt.config.ts";

export default defineConfig({
  ...fmtBase,
  // Prettier formats src/ (`format` runs it first); .nimbus/ and .astro/ are generated.
  ignorePatterns: [
    ...skippedPaths,
    "src/**",
    "*.md",
    ".nimbus/**",
    ".astro/**",
    "dist/**",
    "public/extensions/**",
  ],
});
