import { defineConfig } from "oxfmt";

import { fmtBase, skippedPaths } from "../oxfmt.config.ts";

export default defineConfig({
  ...fmtBase,
  // `.astro` files format through the optional @astrojs/compiler-rs peer.
  astro: true,
  // .nimbus/ and .astro/ are generated. `licenses:check` compares src/lib/licenses.ts byte for
  // byte with what `licenses` writes.
  ignorePatterns: [
    ...skippedPaths,
    "src/lib/licenses.ts",
    "*.md",
    ".nimbus/**",
    ".astro/**",
    "dist/**",
    "public/extensions/**",
  ],
});
