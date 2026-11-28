/** @effect-diagnostics globalConsole:off */
/** @effect-diagnostics nodeBuiltinImport:off */
/** @effect-diagnostics processEnv:off */
/**
 * Package one release target that `build:<target>` already compiled:
 *
 *   dist/release/manifold-cli-<target>.zip         manifold (manifold.exe on Windows),
 *                                                  LICENSE, LICENSE-MIT, ATTRIBUTIONS.md
 *                                                  and THIRD-PARTY-NOTICES.md
 *   dist/release/manifold-cli-<target>.zip.sha256  sha256sum format
 *
 * `manifold upgrade` downloads these names and extracts the executable by name.
 * The binaries bundle GPL-3.0-or-later and MIT/ISC code, so every archive ships
 * the license texts, attributions and the bundled packages' notices.
 *
 * Usage: bun scripts/release-archive.ts <target>
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const TARGETS = ["darwin-arm64", "linux-arm64", "linux-x64", "windows-x64"];
const [target] = process.argv.slice(2);

if (target === undefined || !TARGETS.includes(target)) {
  throw new Error(`Usage: bun scripts/release-archive.ts <${TARGETS.join("|")}>`);
}

const cliDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(cliDir, "..");
const windows = target.startsWith("windows-");
const executable = windows ? "manifold.exe" : "manifold";
const binary = join(cliDir, "dist", `manifold-cli-${target}${windows ? ".exe" : ""}`);
const releaseDir = join(cliDir, "dist", "release");
const stageDir = join(releaseDir, target);
const archive = join(releaseDir, `manifold-cli-${target}.zip`);

// The tag a release builds from, so the notices point at its exact source.
const sourceUrl =
  process.env.GITHUB_REPOSITORY !== undefined && process.env.GITHUB_REF_NAME !== undefined
    ? `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY}/tree/${process.env.GITHUB_REF_NAME}`
    : "https://github.com/jfalava/manifold";

function run(command: string, args: string[], cwd: string): void {
  const proc = spawnSync(command, args, { cwd, stdio: "inherit" });

  if (proc.status !== 0) {
    console.error(`[release-archive] ${command} failed.`);
    process.exit(proc.status === null ? 1 : proc.status);
  }
}

rmSync(stageDir, { recursive: true, force: true });

rmSync(archive, { force: true });

mkdirSync(stageDir, { recursive: true });

copyFileSync(binary, join(stageDir, executable));

chmodSync(join(stageDir, executable), 0o755);

for (const file of ["LICENSE", "LICENSE-MIT", "ATTRIBUTIONS.md"]) {
  copyFileSync(join(repoRoot, file), join(stageDir, file));
}

run(
  process.execPath,
  ["scripts/third-party-notices.ts", join(stageDir, "THIRD-PARTY-NOTICES.md"), sourceUrl],
  cliDir,
);

const entries = [executable, "LICENSE", "LICENSE-MIT", "ATTRIBUTIONS.md", "THIRD-PARTY-NOTICES.md"];

if (process.platform === "win32") {
  const paths = entries.map((entry) => `'${join(stageDir, entry)}'`).join(",");

  run(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -LiteralPath ${paths} -DestinationPath '${archive}' -Force`,
    ],
    stageDir,
  );
} else {
  run("zip", ["-j", archive, ...entries.map((entry) => join(stageDir, entry))], stageDir);
}

const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");

writeFileSync(`${archive}.sha256`, `${digest}  manifold-cli-${target}.zip\n`);

rmSync(stageDir, { recursive: true, force: true });

console.info(`[release-archive] wrote ${archive} and its .sha256`);
