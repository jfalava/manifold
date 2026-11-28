import { agentIgnores, antiSlopEffectRules, antiSlopJsPlugins, base } from "../../oxlint.config.ts";

export default {
  ...base,
  jsPlugins: antiSlopJsPlugins("../..", { effect: true }),
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "dist/**"],
  rules: {
    ...base.rules,
    ...antiSlopEffectRules,
  },
};
