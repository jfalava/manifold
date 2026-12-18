import type { DummyRuleMap, OxlintConfig } from "oxlint";

import {
  agentIgnores,
  antiSlopEffectJsPlugin,
  antiSlopEffectRules,
  base,
} from "../oxlint.config.ts";

// Rules where the admin panel is stricter than, or differs from, the shared base.
const adminRules: DummyRuleMap = {
  // With browser globals, `builtinGlobals` flags Effect's `Option` and every
  // `status` or `event`; the admin panel never enabled this rule.
  "no-shadow": "off",
  "no-console": ["error", { allow: ["warn", "error"] }],
  complexity: ["error", 25],
  "max-depth": ["error", 4],
  "max-params": ["error", 5],
  "max-statements": ["error", 40],
  "import/no-cycle": "error",
  "import/no-self-import": "error",
  "typescript/no-unsafe-type-assertion": "error",
  // Side-effect-only stylesheet imports are the standard Vite pattern.
  "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
};

// Object spread instead of oxlint `extends`: extends-based inheritance drops
// env/globals/overrides from the parent config.
const config: OxlintConfig = {
  ...base,
  plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise"],
  jsPlugins: [...(base.jsPlugins ?? []), antiSlopEffectJsPlugin],
  categories: {
    correctness: "error",
    suspicious: "warn",
  },
  env: {
    browser: true,
    es2024: true,
  },
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts", "public/**", "dist/**"],
  rules: {
    ...base.rules,
    ...antiSlopEffectRules,
    ...adminRules,
  },
  overrides: [
    ...(base.overrides ?? []),
    {
      // The browser app must not import the Worker's modules: their top-level programs keep the
      // whole API client, and its `cloudflare:workers` import, in the browser bundle.
      files: [
        "src/pages/**",
        "src/{App,chrome,client,entry,frame,icon,navigation,routes}.ts",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: [
                  "**/lib/registry",
                  "**/lib/effect-host",
                  "**/lib/access-auth",
                  "**/api-server",
                  "**/server",
                ],
                message: "Worker-only module; move what the browser needs to a client-safe one.",
              },
            ],
          },
        ],
      },
    },
    {
      // Correctness is an error here, including in tests.
      files: ["**/*.{test,spec,integration,e2e}.{ts,tsx,mts,cts}"],
      rules: { "typescript/unbound-method": "error" },
    },
  ],
};

export default config;
