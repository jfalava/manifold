import { agentIgnores, base } from "../oxlint.config.ts";

// Object spread instead of oxlint `extends`: extends-based inheritance drops
// env/globals/overrides from the parent config.
export default {
  ...base,
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "catalog-assets/**", "dist/**"],
};
