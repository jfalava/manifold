/**
 * Runs `reuse lint` (REUSE.toml and LICENSES/) with the pinned REUSE version,
 * through whichever Python tool runner the machine has:
 *
 * - `uvx`: Cloudflare Workers Builds ships uv.
 * - `pipx run`: GitHub's ubuntu runners ship pipx but not uv.
 * - `reuse` on PATH: hosts that install it directly, such as NixOS.
 *
 * The `charset-normalizer` extra replaces libmagic, which the Workers Builds
 * image lacks.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const REUSE = "reuse[charset-normalizer]==6.2.0";
const root = resolve(import.meta.dirname, "..");

const runners: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["uvx", ["--from", REUSE, "reuse", "lint"]],
  ["pipx", ["run", "--spec", REUSE, "reuse", "lint"]],
  ["reuse", ["lint"]],
];

const available = (command: string): boolean =>
  spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;

const runner = runners.find(([command]) => available(command));

if (runner === undefined) {
  console.error("licenses:check needs uvx, pipx or reuse on PATH to run `reuse lint`.");
  process.exit(1);
}

const [command, args] = runner;
const lint = spawnSync(command, args, { cwd: root, stdio: "inherit" });

process.exit(lint.status ?? 1);
