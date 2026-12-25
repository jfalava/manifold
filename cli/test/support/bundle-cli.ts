/** @effect-diagnostics nodeBuiltinImport:off */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import type { TestProject } from "vitest/node";

/**
 * The `*-cli` tests start hundreds of `bun` processes. Loading the CLI from source costs each one
 * about 0.45 s of CPU, and from one file about 0.15 s, so the suite bundles it once.
 * `browser-view` stays outside the bundle because tests replace it with `mock.module`.
 */
const bundle = (): void => {
  execFileSync(
    "bun",
    [
      "build",
      "index.ts",
      "test/support/cli-entry.ts",
      "--target=bun",
      "--external=@/browser-view",
      "--entry-naming=[name].js",
      "--outdir=dist/test",
    ],
    {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
};

export default function setup(project: TestProject): void {
  bundle();
  project.onTestsRerun(bundle);
}
