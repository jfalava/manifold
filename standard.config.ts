import { defineStandard } from "@jfalava/ts-standard";

// Where this repo differs from the TypeScript scripts and workflows standard; its README's
// "Exceptions to the scripts standard" and "CI and releases" say why.
export default defineStandard({
  toolchains: { docs: "astro" },
  ci: { ignoreRemove: ["**/README.md", ".github/dependabot.yml"] },
  release: { branch: "stable" },
  exceptions: [
    {
      rule: "scripts/no-root-shortcuts",
      where: ".",
      script: "manifold",
      why: "`bun run manifold` is how the docs tell people to run the CLI from source.",
    },
    {
      rule: "tsconfig/no-emit",
      where: "tsconfig.base.json",
      why: "`build:types` emits the declarations the project references read; each package sets `noEmit`.",
    },
    {
      rule: "workflows/ci-reference",
      where: ".github/workflows/ci.yml",
      why: "Restoring and saving the 1.4 GB Bun cache takes about 45 s; a cold install takes about 11 s.",
    },
  ],
});
