import { agentIgnores, base } from "../../oxlint.config.ts";

export default {
  ...base,
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "dist/**"],
};
