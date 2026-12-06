/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics extendsNativeError:off */
/** @effect-diagnostics globalTimers:off */
/** @effect-diagnostics newPromise:off */
/** @effect-diagnostics nodeBuiltinImport:off */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, rename, rm, writeFile } from "node:fs/promises";

import { extractZipBinary } from "@/upgrade/archive";
import type { CliRelease } from "@/upgrade/release";

const quotePowerShellLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [250, 500] as const;

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

class DownloadError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error && cause.message ? cause.message : String(cause);

const isRetryableNetworkError = (cause: unknown): boolean =>
  cause instanceof Error && /connection|fetch|network|socket|timeout/i.test(cause.message);

const waitForRetry = (attempt: number): Promise<void> => {
  const delay = RETRY_DELAYS_MS[attempt - 1] ?? RETRY_DELAYS_MS[1];

  return new Promise((resolve) => {
    setTimeout(resolve, delay);
  });
};

const downloadAttempt = async (
  url: string,
  label: string,
  fetcher: Fetcher,
): Promise<Uint8Array> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

  try {
    const response = await fetcher(url, {
      headers: { "User-Agent": "manifold-cli" },
      redirect: "follow",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new DownloadError(
        `${label} failed with HTTP ${response.status}: ${url}`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }

    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (controller.signal.aborted) {
      throw new DownloadError(`${label} timed out after ${DOWNLOAD_TIMEOUT_MS}ms.`, true);
    }

    if (error instanceof DownloadError) {
      throw error;
    }

    throw new DownloadError(`${label}: ${errorMessage(error)}`, isRetryableNetworkError(error));
  } finally {
    clearTimeout(timer);
  }
};

export const downloadBytes = async (
  url: string,
  label: string,
  fetcher: Fetcher = fetch,
): Promise<Uint8Array> => {
  let lastError: unknown;

  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      return await downloadAttempt(url, label, fetcher);
    } catch (error) {
      lastError = error;

      if (!(error instanceof DownloadError && error.retryable) || attempt === DOWNLOAD_ATTEMPTS) {
        throw error;
      }

      await waitForRetry(attempt);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} failed.`);
};

export const checksumFromFile = (contents: string): string => {
  const checksum = /^([a-fA-F0-9]{64})(?:\s|$)/.exec(contents.trim())?.[1];

  if (!checksum) {
    throw new Error("Release checksum file is invalid.");
  }

  return checksum.toLowerCase();
};

export const scheduleWindowsReplacement = (
  temporaryPath: string,
  targetPath: string,
  waitingProcessId = process.pid,
): void => {
  const script = [
    `Wait-Process -Id ${waitingProcessId}`,
    `Move-Item -LiteralPath ${quotePowerShellLiteral(temporaryPath)} -Destination ${quotePowerShellLiteral(targetPath)} -Force`,
  ].join("; ");

  const encodedScript = Buffer.from(script, "utf16le").toString("base64");

  const child = spawn(
    "cmd.exe",
    [
      "/d",
      "/c",
      "start",
      "",
      "/b",
      "powershell.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      encodedScript,
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );

  child.unref();
};

export const installRelease = async (
  release: CliRelease,
  targetPath: string,
  fetcher: Fetcher = fetch,
): Promise<void> => {
  const assetBytes = await downloadBytes(release.assetUrl, "Release asset", fetcher);
  const checksumBytes = await downloadBytes(release.checksumUrl, "Release checksum", fetcher);
  const expectedChecksum = checksumFromFile(new TextDecoder().decode(checksumBytes));
  const actualChecksum = createHash("sha256").update(assetBytes).digest("hex");

  if (actualChecksum !== expectedChecksum) {
    throw new Error(
      `Downloaded release asset checksum mismatch (expected ${expectedChecksum}, received ${actualChecksum}).`,
    );
  }

  const bytes = extractZipBinary(assetBytes, release.executableName);

  const temporaryPath = `${targetPath}.upgrade-${process.pid}`;

  try {
    await writeFile(temporaryPath, bytes, { mode: 0o755 });

    if (process.platform === "win32") {
      scheduleWindowsReplacement(temporaryPath, targetPath);

      return;
    }

    await chmod(temporaryPath, 0o755);

    // The release workflow signs the darwin binary, so it is installed as
    // published. Re-signing would not keep keychain access across releases:
    // without an Apple Team ID the keychain keys items to the binary's cdhash.
    await rename(temporaryPath, targetPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });

    throw error;
  }
};
