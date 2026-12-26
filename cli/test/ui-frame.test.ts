/** @effect-diagnostics nodeBuiltinImport:off */
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

describe("hierarchical terminal output", () => {
  it("keeps reports on stdout and suppresses transient updates when redirected", () => {
    const result = spawnSync("bun", ["dist/test/index.js", "debug", "ui", "--interval", "0.001"], {
      cwd: new URL("..", import.meta.url).pathname,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("SELECTION sample-entry");
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stderr).not.toContain("\u001b");
    expect(result.stderr.match(/Search MangaNato/g)).toHaveLength(1);
    expect(result.stdout + result.stderr).not.toContain("Searching catalog · update");
  });
});
