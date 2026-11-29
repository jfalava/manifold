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
  },
};
