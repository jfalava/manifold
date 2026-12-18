import cloudflare from "@cloudflare/oxlint-config";
import { recommended } from "@effect/tsgo/oxlint-presets";
import { defineConfig, type DummyRule, type DummyRuleMap, type OxlintConfig } from "oxlint";

// @cloudflare/oxlint-config without its root-only options, which the default export adds.
const { options: presetOptions, ...preset } = cloudflare;

// The anti-slop rules the preset does not carry, published by @jfalava/ts-standard. Absolute
// paths, as the preset uses, resolve the same from every workspace config.
const antiSlop = new URL(import.meta.resolve("@jfalava/ts-standard/oxlint")).pathname;
const antiSlopEffect = new URL(import.meta.resolve("@jfalava/ts-standard/oxlint/effect")).pathname;

// Effect plugin is opt-in: only packages with a direct `effect` dependency add it, with
// antiSlopEffectRules (skill: install-anti-slop).
export const antiSlopEffectJsPlugin = {
  name: "anti-slop-effect",
  specifier: antiSlopEffect,
};

// Agent-tool directories can appear anywhere; never lint them as source.
// Patterns resolve relative to each consuming config's directory.
export const agentIgnores = [
  ".agent/**",
  ".agents/**",
  ".claude/**",
  ".codex/**",
  ".continue/**",
  ".cursor/**",
  ".gemini/**",
  ".opencode/**",
  ".pi/**",
  ".roo/**",
  ".windsurf/**",
];

// typeof is allowed only inside type-predicate parsers (`allowInTypeGuards`).
// Remaining unknown params and Record<string, unknown> are errors: parse at I/O
// into JsonObject / named domain types (`@manifold/json`).
export const antiSlopRules: Record<string, DummyRule> = {
  "oxc/no-accumulating-spread": "error",
  "anti-slop/no-module-mocking": "error",
  "anti-slop/require-safety-comment-for-type-assertion": "error",
};

export const antiSlopEffectRules: Record<string, DummyRule> = {
  "anti-slop-effect/no-manual-effect-error-tag": "error",
  "anti-slop-effect/no-manual-tag-comparison": "error",
  "anti-slop-effect/no-manual-tagged-construction": "error",
  "anti-slop-effect/prefer-effect-match": "error",
  "anti-slop-effect/no-service-constructor-imports": "error",
};

/** Generic + Effect anti-slop rules for packages that depend on `effect`. */
export const antiSlopRulesWithEffect: Record<string, DummyRule> = {
  ...antiSlopRules,
  ...antiSlopEffectRules,
};

const builtinRules: DummyRuleMap = {
  "typescript/no-explicit-any": "error",
  "typescript/no-unsafe-assignment": "error",
  "typescript/no-unsafe-call": "error",
  "typescript/no-unsafe-member-access": "error",
  "typescript/no-unsafe-return": "error",
  "no-unused-vars": [
    "error",
    {
      vars: "all",
      args: "after-used",
      caughtErrors: "all",
      ignoreRestSiblings: false,
      varsIgnorePattern: "^_",
      argsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    },
  ],
  "no-undef": "error",
  "no-unreachable": "error",
  "no-dupe-keys": "error",
  "no-dupe-class-members": "error",
  "no-fallthrough": "error",
  // Type imports stay separate, as consistent-type-specifier-style requires.
  "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
  "no-implied-eval": "error",
  "no-eval": "error",
  "no-debugger": "error",
  "no-console": [
    "error",
    {
      allow: ["warn", "error", "info"],
    },
  ],
  "no-with": "error",
  "no-proto": "error",
  "no-new-wrappers": "error",
  "no-iterator": "error",
  "no-labels": "error",
  "no-var": "error",
  "no-shadow": [
    "error",
    {
      hoist: "functions",
      builtinGlobals: true,
    },
  ],
  "no-param-reassign": "error",
  "no-extend-native": "error",
  "no-func-assign": "error",
  "no-empty-function": "error",
  "no-extra-bind": "error",
  "no-useless-constructor": "error",
  "no-unused-expressions": "error",
  eqeqeq: [
    "error",
    "always",
    {
      null: "ignore",
    },
  ],
  curly: ["error", "all"],
  "no-implicit-coercion": [
    "error",
    {
      boolean: true,
      number: true,
      string: true,
      disallowTemplateShorthand: true,
    },
  ],
  "prefer-const": [
    "error",
    {
      destructuring: "all",
    },
  ],
  "prefer-arrow-callback": "error",
  // First-enable calibration: existing entrypoints (api handle, cli migrators)
  // exceed tBC's 40/80. Tighten after the split pass (memory: lint complexity debt).
  complexity: ["error", 200],
  "max-depth": ["error", 8],
  "max-params": ["error", 6],
  "max-statements": ["error", 200],
  "import/no-duplicates": "error",
  "import/no-mutable-exports": "error",
  // Vitest's expect takes a failure message as its second argument.
  "vitest/valid-expect": ["error", { maxArgs: 2 }],
};

// Rules that may never be disabled: casts and non-null assertions both have a typed
// alternative. scripts/check-lint-directives.ts fails
// `bun run check` on any disable comment that names one of these.
export const strictRules = {
  "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
  "typescript/no-non-null-assertion": "error",
} satisfies DummyRuleMap;

// Preset rules left as this repo had them, or turned off for good.
const policyRules: DummyRuleMap = {
  // Off as before the preset; admin turns it on for itself.
  "typescript/no-unsafe-type-assertion": "off",
  // Taste: `T[]` and `Array<T>` are both fine.
  "typescript/array-type": "off",
  // Effect idioms: `import * as Schema`, Data.TaggedError classes checked with instanceof, and
  // generator callbacks declared next to their Effect.gen.
  "import/no-namespace": "off",
  "@nkzw/no-instanceof": "off",
  "unicorn/consistent-function-scoping": "off",
  "array-callback-return": "off",
};

// No package renders React since the admin moved to Effect UI, so the preset's React plugin
// and rules are dropped.
const isReact = (name: string) => name === "react" || name.startsWith("react/");

const rules: DummyRuleMap = Object.fromEntries(
  Object.entries({
    ...preset.rules,
    ...recommended.rules,
    ...builtinRules,
    ...antiSlopRules,
    ...policyRules,
    ...strictRules,
  }).filter(([name]) => !isReact(name)),
);

// The preset relaxes these in test files; tests stay as strict as the rest of the code.
const testStrictRules = [
  "typescript/no-explicit-any",
  "typescript/no-non-null-assertion",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-member-access",
  "typescript/only-throw-error",
].map((rule): [string, DummyRule] => [rule, rules[rule] ?? "off"]);

const plugins: NonNullable<OxlintConfig["plugins"]> = [
  ...(preset.plugins ?? []),
  ...(recommended.plugins ?? []),
  "eslint",
  "typescript",
  "unicorn",
  "oxc",
  "import",
  "promise",
];

// Strict application base: @cloudflare/oxlint-config, the @effect/tsgo recommended preset, the
// anti-slop plugins and this repo's rules, which win where they overlap. Workspace
// configs spread this and add their own ignorePatterns, and antiSlopEffectJsPlugin where they
// use Effect.
//
// Oxlint accepts `options` only in the root config, so `base` carries no `options`: every
// workspace `lint` script passes `--type-aware --type-check` on the command line instead. The
// default export below sets them for a lint run from the repository root.
export const base: OxlintConfig = {
  ...preset,
  plugins: plugins.filter((plugin, index) => plugins.indexOf(plugin) === index && !isReact(plugin)),
  jsPlugins: [...(preset.jsPlugins ?? []), { name: "anti-slop", specifier: antiSlop }],
  // The preset turns oxlint's correctness category off.
  categories: { correctness: "error" },
  env: {
    node: true,
    browser: false,
    es2022: true,
  },
  globals: {
    Bun: "readonly",
    // Paperback extension runtime injects Application; tracker/paperback-*
    // packages call it as a free global (see @paperback/types).
    Application: "readonly",
  },
  overrides: [
    ...(preset.overrides ?? []),
    {
      files: [
        "**/*.{test,spec,integration,e2e}.{ts,tsx,mts,cts}",
        "**/__tests__/**/*.{ts,tsx,mts,cts}",
      ],
      rules: {
        ...Object.fromEntries(testStrictRules),
        // A correctness rule, so it ran in tests before the preset turned it off there.
        "typescript/unbound-method": "error",
      },
    },
    {
      files: ["*.test.ts", "**/*.test.ts", "scripts/**"],
      rules: {
        "no-shadow": "off",
      },
    },
  ],
  rules,
};

export default defineConfig({
  ...base,
  options: {
    ...presetOptions,
    typeAware: true,
    typeCheck: true,
  },
});
