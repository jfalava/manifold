import {
  agentIgnores,
  antiSlopEffectJsPlugin,
  antiSlopEffectRules,
  base,
} from "../oxlint.config.ts";

// Object spread instead of oxlint `extends`: extends-based inheritance drops
// env/globals/overrides from the parent config.
export default {
  ...base,
  jsPlugins: [...(base.jsPlugins ?? []), antiSlopEffectJsPlugin],
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", ".alchemy/**"],
  rules: {
    ...base.rules,
    ...antiSlopEffectRules,
  },
};
