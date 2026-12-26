/** @effect-diagnostics nodeBuiltinImport:off */
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

const mutatingCommands = [
  ["migrate", "mangadex-to-anilist"],
  ["migrate", "anilist-to-mangadex"],
  ["migrate", "anilist-to-mal"],
  ["anilist", "wipe", "manga"],
  ["mal", "wipe", "manga"],
  ["mangadex", "stale-status"],
  ["mangadex", "unfollow-dropped"],
  ["ops", "retry"],
  ["registry", "import"],
] as const;

describe("remote mutation safeguards", () => {
  it("offers one provider filter for every source", () => {
    const help = (command: string[]) =>
      spawnSync("bun", ["dist/test/index.js", ...command, "--help"], {
        cwd: new URL("..", import.meta.url).pathname,
        encoding: "utf8",
      });

    const filter = help(["pas5", "filter"]);
    expect(filter.status).toBe(0);
    expect(filter.stdout).toContain("--exclude-source");
  });

  for (const command of mutatingCommands) {
    it(`${command.join(" ")} exposes --apply`, () => {
      const result = spawnSync("bun", ["dist/test/index.js", ...command, "--help"], {
        cwd: new URL("..", import.meta.url).pathname,
        encoding: "utf8",
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--apply");
    });
  }
});
