import {
  agentIgnores,
  antiSlopEffectJsPlugin,
  antiSlopEffectRules,
  base,
} from "../../oxlint.config.ts";

export default {
  ...base,
  jsPlugins: [...(base.jsPlugins ?? []), antiSlopEffectJsPlugin],
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "dist/**"],
  rules: {
    ...base.rules,
    ...antiSlopEffectRules,
    // Paperback's JSCore console has log/warn/error, but no info method.
    "no-console": ["error", { allow: ["log", "warn", "error"] }],
  },
};
