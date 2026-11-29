import { defineConfig } from "oxlint";

import { agentIgnores, base } from "../../oxlint.config.ts";

// No direct `effect` dependency — generic anti-slop only.
export default defineConfig({
  ...base,
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "dist/**"],
});
