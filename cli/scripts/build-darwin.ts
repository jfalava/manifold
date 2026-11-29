/** @effect-diagnostics globalConsole:off */
/** @effect-diagnostics nodeBuiltinImport:off */
/** @effect-diagnostics processEnv:off */
/**
 * Compile the darwin-arm64 CLI binary, then codesign it.
 *
 * Identity resolution for signing:
 *   1. $MANIFOLD_SIGNING_P12 (base64 PKCS#12) and $MANIFOLD_SIGNING_P12_PASSWORD,
 *      as the release workflow passes them: imported into a throwaway keychain
 *      and signed as "Manifold Dev Signing"
 *   2. $MANIFOLD_SIGN_IDENTITY, if set
 *   3. the first valid codesigning identity in the login keychain, preferring
 *      a CN containing "Manifold"
 *   4. otherwise signing is skipped (exit 0) and the binary stays as-is
 *      (bun emits an ad-hoc signature) so cross-target `build:all` runs on
 *      non-mac hosts don't fail
 *
 * On GitHub Actions a missing P12 fails the build instead, so a release never
 * ships an ad-hoc signed binary. Provision a local identity once with
 * `bun run signing:provision`.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const OUTFILE = resolve("dist", "manifold-cli-darwin-arm64");
const RELEASE_IDENTITY = "Manifold Dev Signing";

function findIdentity(): string | null {
  if (process.env.MANIFOLD_SIGN_IDENTITY) {
    return process.env.MANIFOLD_SIGN_IDENTITY;
  }

  if (process.platform !== "darwin") {
    return null;
  }

  const probe = spawnSync("security", ["find-identity", "-v", "-p", "codesigning"], {
    encoding: "utf8",
  });

  const candidates = (probe.stdout ?? "")
    .split("\n")
    .map((line) => line.match(/^\s*\d+\)\s+[0-9a-fA-F]+\s+"(.+)"$/)?.[1])
    .filter((name): name is string => name !== undefined);

  return candidates.find((name) => /manifold/i.test(name)) ?? candidates[0] ?? null;
}

function run(name: string, args: string[], label: string): void {
  const proc = spawnSync(name, args, { stdio: "inherit" });

  if (proc.status !== 0) {
    console.error(
      `[build:darwin-arm64] ${label} failed. If the keychain is locked run \`security unlock-keychain\`, and if codesign asks for key access click Always Allow. Provision an identity with \`bun run signing:provision\`.`,
    );
    process.exit(proc.status === null ? 1 : proc.status);
  }
}

function output(name: string, args: string[]): string {
  const proc = spawnSync(name, args, { encoding: "utf8" });

  if (proc.status !== 0) {
    console.error(`[build:darwin-arm64] ${name} ${args[0] ?? ""} failed:\n${proc.stderr}`);
    process.exit(proc.status === null ? 1 : proc.status);
  }

  return proc.stdout;
}

function sign(identity: string, keychain?: string): void {
  console.info(`[build:darwin-arm64] signing with identity "${identity}"`);
  const keychainArgs = keychain === undefined ? [] : ["--keychain", keychain];

  run(
    "codesign",
    ["--force", "--timestamp", "--sign", identity, ...keychainArgs, OUTFILE],
    "codesign sign",
  );
  run("codesign", ["--verify", "--strict", OUTFILE], "codesign verify");
  run("codesign", ["-dv", OUTFILE], "codesign info");
}

// Imports the release certificate into a keychain that exists only for this
// build, signs with it, and deletes the keychain and the decoded P12.
function signWithP12(p12: string, password: string): void {
  const workDir = mkdtempSync(join(tmpdir(), "manifold-signing-"));
  const p12File = join(workDir, "signing.p12");
  const keychain = join(workDir, "signing.keychain-db");
  const keychainPassword = output("openssl", ["rand", "-hex", "32"]).trim();

  try {
    writeFileSync(p12File, Buffer.from(p12, "base64"));
    run("security", ["create-keychain", "-p", keychainPassword, keychain], "create keychain");
    run(
      "security",
      ["import", p12File, "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"],
      "import P12",
    );

    const searchList = output("security", ["list-keychains", "-d", "user"])
      .split("\n")
      .map((line) => line.trim().replaceAll(/^"|"$/g, ""))
      .filter((line) => line !== "");

    run(
      "security",
      ["list-keychains", "-d", "user", "-s", keychain, ...searchList],
      "add keychain to search list",
    );
    run("security", ["unlock-keychain", "-p", keychainPassword, keychain], "unlock keychain");
    output("security", [
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:",
      "-k",
      keychainPassword,
      keychain,
    ]);
    sign(RELEASE_IDENTITY, keychain);
  } finally {
    spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    rmSync(workDir, { recursive: true, force: true });
  }
}

mkdirSync("dist", { recursive: true });

run(
  "bun",
  ["build", "--compile", "--target=bun-darwin-arm64", "index.ts", "--outfile", OUTFILE],
  "bun build --compile",
);

console.info(`[build:darwin-arm64] compiled ${OUTFILE}`);

const p12 = process.env.MANIFOLD_SIGNING_P12 ?? "";

if (p12 !== "") {
  signWithP12(p12, process.env.MANIFOLD_SIGNING_P12_PASSWORD ?? "");
  process.exit(0);
}

if (process.env.GITHUB_ACTIONS === "true") {
  console.error(
    "[build:darwin-arm64] MANIFOLD_SIGNING_P12 is not set; refusing to release an ad-hoc signed darwin binary.",
  );
  process.exit(1);
}

const identity = findIdentity();

if (!identity) {
  if (process.platform !== "darwin") {
    console.info(`[build:darwin-arm64] skipping codesign on ${process.platform}`);
  } else {
    console.info(
      "[build:darwin-arm64] no codesigning identity in keychain; skipping sign. Provision one with `bun run signing:provision`.",
    );
  }

  process.exit(0);
}

sign(identity);
