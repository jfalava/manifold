import type { DummyRuleMap, OxlintConfig } from "oxlint";

import {
  agentIgnores,
  antiSlopEffectJsPlugin,
  antiSlopEffectRules,
  base,
} from "../oxlint.config.ts";

// Rules where the admin panel is stricter than, or differs from, the shared base.
const adminRules: DummyRuleMap = {
  // With browser globals, `builtinGlobals` flags Effect's `Option`, Kumo's `Text`
  // and every `status` or `event`; the admin panel never enabled this rule.
  "no-shadow": "off",
  "no-underscore-dangle": ["error", { allow: ["_splat"] }],
  "no-console": ["error", { allow: ["warn", "error"] }],
  complexity: ["error", 25],
  "max-depth": ["error", 4],
  "max-params": ["error", 5],
  "max-statements": ["error", 40],
  "import/no-cycle": "error",
  "import/no-self-import": "error",
  "react/jsx-key": "error",
  "react/jsx-no-undef": "error",
  "react/react-in-jsx-scope": "off",
  "react/no-direct-mutation-state": "error",
  "react/no-find-dom-node": "error",
  "react/no-danger": "error",
  "typescript/no-unsafe-type-assertion": "error",
  "typescript/no-unnecessary-type-assertion": "warn",
  // TanStack Table column defs pass cell renderers as config props.
  "react/no-unstable-nested-components": ["warn", { allowAsProps: true }],
  // Side-effect-only stylesheet imports are the standard Vite pattern.
  "import/no-unassigned-import": ["warn", { allow: ["**/*.css"] }],
};

// Object spread instead of oxlint `extends`: extends-based inheritance drops
// env/globals/overrides from the parent config.
const config: OxlintConfig = {
  ...base,
  plugins: ["eslint", "react", "typescript", "jsx-a11y", "unicorn", "oxc", "import", "promise"],
  jsPlugins: [...(base.jsPlugins ?? []), antiSlopEffectJsPlugin],
  categories: {
    correctness: "error",
    suspicious: "warn",
  },
  env: {
    browser: true,
    es2024: true,
  },
  ignorePatterns: [
    ...agentIgnores,
    "*.d.ts",
    "**/*.d.ts",
    "public/**",
    "dist/**",
    "src/routeTree.gen.ts",
  ],
  rules: {
    ...base.rules,
    ...antiSlopEffectRules,
    ...adminRules,
  },
  overrides: [
    ...(base.overrides ?? []),
    {
      // Correctness is an error here, including in tests.
      files: ["**/*.{test,spec,integration,e2e}.{ts,tsx,mts,cts}"],
      rules: { "typescript/unbound-method": "error" },
    },
  ],
};

export default config;
