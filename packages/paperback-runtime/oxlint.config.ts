import { agentIgnores, antiSlopEffectRules, antiSlopJsPlugins, base } from "../../oxlint.config.ts";

export default {
  ...base,
  jsPlugins: antiSlopJsPlugins("../..", { effect: true }),
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "dist/**"],
  rules: {
    ...base.rules,
    ...antiSlopEffectRules,
    // Paperback's JSCore console has log/warn/error, but no info method.
    "no-console": ["error", { allow: ["log", "warn", "error"] }],
  },
};
