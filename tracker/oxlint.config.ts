import { agentIgnores, base } from "../oxlint.config.ts";

// Object spread instead of oxlint `extends`: extends-based inheritance drops
// env/globals/overrides from the parent config.
export default {
  ...base,
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "bundles/**", "dist/**"],
  rules: {
    ...base.rules,
    // Paperback's JSCore console has log/warn/error, but no info method.
    "no-console": ["error", { allow: ["log", "warn", "error"] }],
  },
};
