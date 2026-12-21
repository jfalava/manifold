import { agentIgnores, base } from "../../oxlint.config.ts";

export default {
  ...base,
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "dist/**"],
  rules: {
    ...base.rules,
    // Paperback's JSCore console has log/warn/error, but no info method.
    "no-console": ["error", { allow: ["log", "warn", "error"] }],
  },
};
