import { defineConfig } from "oxfmt";

import { skippedPaths, workspaceFmt } from "../oxfmt.config.ts";
import { agentIgnores } from "../oxlint.config.ts";

export default defineConfig({
  ...workspaceFmt,
  sortImports: {
    order: "asc",
    newlinesBetween: true,
    internalPattern: ["@/"],
    sortSideEffects: false,
    groups: [
      ["builtin"],
      ["external", "type-external"],
      ["internal", "type-internal"],
      ["parent", "type-parent"],
      ["sibling", "type-sibling"],
      ["index", "type-index"],
      ["unknown"],
    ],
  },
  sortTailwindcss: {
    stylesheet: "./src/styles/globals.css",
    attributes: ["class", "className"],
    functions: ["clsx", "cn", "cva", "twMerge"],
    preserveDuplicates: false,
    preserveWhitespace: false,
  },
  ignorePatterns: [
    ...skippedPaths,
    ...agentIgnores,
    "cloudflare-env.d.ts",
    "src/routeTree.gen.ts",
    "dist/**",
  ],
});
