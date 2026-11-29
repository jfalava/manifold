/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalJson:off */
/** @effect-diagnostics nodeBuiltinImport:off */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";

import { requestHref } from "@manifold/json";
import { describe, expect, test } from "vitest";

// Leaf modules rather than the `../src/upgrade` barrel: the barrel re-exports through the `@/`
// path alias, which oxlint's type-aware pass does not resolve for test files.
import { extractZipBinary } from "../src/upgrade/archive";
import { checksumFromFile, downloadBytes, installRelease } from "../src/upgrade/install";
import { assetNameFor, executableNameFor, executablePath } from "../src/upgrade/platform";
import { latestCliRelease } from "../src/upgrade/release";
import { isNewerVersion, parseCliVersion } from "../src/upgrade/version";

const appendBytes = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
};

const makeZip = (fileName: string, contents: string): Uint8Array => {
  const name = new TextEncoder().encode(fileName);
  const uncompressed = new TextEncoder().encode(contents);
  const compressed = new Uint8Array(deflateRawSync(uncompressed));
  const local = new Uint8Array(30 + name.length + compressed.length);
  const localView = new DataView(local.buffer);
  localView.setUint32(0, 0x04_03_4b_50, true);
  localView.setUint16(4, 20, true);
  localView.setUint16(8, 8, true);
  localView.setUint32(18, compressed.length, true);
  localView.setUint32(22, uncompressed.length, true);
  localView.setUint16(26, name.length, true);
  local.set(name, 30);
  local.set(compressed, 30 + name.length);

  const central = new Uint8Array(46 + name.length);
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02_01_4b_50, true);
  centralView.setUint16(4, 20, true);
  centralView.setUint16(6, 20, true);
  centralView.setUint16(10, 8, true);
  centralView.setUint32(20, compressed.length, true);
  centralView.setUint32(24, uncompressed.length, true);
  centralView.setUint16(28, name.length, true);
  central.set(name, 46);

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06_05_4b_50, true);
  endView.setUint16(8, 1, true);
  endView.setUint16(10, 1, true);
  endView.setUint32(12, central.length, true);
  endView.setUint32(16, local.length, true);

  return appendBytes([local, central, end]);
};

describe("upgrade command helpers", () => {
  test("compares stable CLI versions", () => {
    expect(parseCliVersion("cli-v1.2.3")).toEqual([1, 2, 3]);
    expect(parseCliVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(isNewerVersion("1.3.0", "1.2.9")).toBe(true);
    expect(isNewerVersion("1.2.3", "1.2.3")).toBe(false);
    expect(isNewerVersion("1.2.2", "1.2.3")).toBe(false);
  });

  test("maps supported release assets", () => {
    expect(assetNameFor("darwin", "arm64")).toBe("manifold-cli-darwin-arm64.zip");
    expect(executableNameFor("darwin", "arm64")).toBe("manifold");
    expect(assetNameFor("win32", "x64")).toBe("manifold-cli-windows-x64.zip");
    expect(executableNameFor("win32", "x64")).toBe("manifold.exe");
    expect(() => assetNameFor("win32", "arm64")).toThrow("not supported");
  });

  test("only accepts the compiled executable as its replacement target", () => {
    expect(() => executablePath("/repo/index.ts", "/usr/bin/bun")).toThrow("compiled");
    expect(executablePath("/$bunfs/root/manifold", "/Users/test/.local/bin/manifold")).toBe(
      "/Users/test/.local/bin/manifold",
    );
    expect(
      executablePath(
        String.raw`B:\~BUN\root\manifold.exe`,
        String.raw`C:\Users\test\.local\bin\manifold.exe`,
      ),
    ).toBe(String.raw`C:\Users\test\.local\bin\manifold.exe`);
  });

  test("parses release checksum files", () => {
    expect(checksumFromFile(`${"A".repeat(64)}  manifold-cli-linux-x64.zip\n`)).toBe(
      "a".repeat(64),
    );
    expect(() => checksumFromFile("not-a-checksum")).toThrow("invalid");
  });

  test("extracts the expected executable from a deflated ZIP archive", () => {
    const archive = makeZip("manifold", "Mach-O test binary");

    expect(extractZipBinary(archive, "manifold")).toEqual(
      new TextEncoder().encode("Mach-O test binary"),
    );
    expect(() => extractZipBinary(archive, "unexpected-name")).toThrow("does not contain");
  });

  test("retries transient download failures", async () => {
    let attempts = 0;

    const fetcher = async () => {
      attempts += 1;

      if (attempts < 3) {
        throw new Error("The socket connection was closed unexpectedly.");
      }

      return new Response(new Uint8Array([1, 2, 3]));
    };

    await expect(
      downloadBytes("https://example.test/asset", "Release asset", fetcher),
    ).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(attempts).toBe(3);
  });

  test("selects a stable CLI release and its zip assets", async () => {
    const asset = "manifold-cli-linux-x64.zip";

    const downloads = "https://github.com/jfalava/manifold/releases/download/cli-v0.3.0";

    const fetcher = async () =>
      new Response(
        JSON.stringify([
          { draft: false, prerelease: false, tag_name: "docs-v99.0.0", assets: [] },
          { draft: false, prerelease: true, tag_name: "v98.0.0", assets: [] },
          {
            draft: false,
            prerelease: false,
            tag_name: "cli-v0.2.0",
            assets: [],
          },
          {
            draft: false,
            prerelease: false,
            tag_name: "cli-v0.4.0",
            assets: [],
          },
          {
            draft: false,
            prerelease: false,
            tag_name: "cli-v0.3.0",
            assets: [
              {
                name: asset,
                browser_download_url: `${downloads}/${asset}`,
              },
              {
                name: `${asset}.sha256`,
                browser_download_url: `${downloads}/${asset}.sha256`,
              },
            ],
          },
        ]),
      );

    await expect(latestCliRelease(asset, "manifold", fetcher)).resolves.toEqual({
      version: "0.3.0",
      assetUrl: `${downloads}/${asset}`,
      checksumUrl: `${downloads}/${asset}.sha256`,
      executableName: "manifold",
    });
  });

  const releaseWithAssets = (tag: string, asset: string) => ({
    draft: false,
    prerelease: false,
    tag_name: tag,
    assets: [
      {
        name: asset,
        browser_download_url: `https://github.com/jfalava/manifold/releases/download/${tag}/${asset}`,
      },
      {
        name: `${asset}.sha256`,
        browser_download_url: `https://github.com/jfalava/manifold/releases/download/${tag}/${asset}.sha256`,
      },
    ],
  });

  // v<version> replaced cli-v<version>: the version decides, not the prefix.
  test.each([
    ["cli-v0.6.1", "v0.7.0"],
    ["v1.9.0", "cli-v1.10.0"],
  ])("selects %s before %s by version in either API order", async (older, newer) => {
    const asset = "manifold-cli-linux-x64.zip";

    for (const tags of [
      [older, newer],
      [newer, older],
    ]) {
      const fetcher = async () => Response.json(tags.map((tag) => releaseWithAssets(tag, asset)));

      await expect(latestCliRelease(asset, "manifold", fetcher)).resolves.toMatchObject({
        version: newer.replace(/^(?:cli-)?v/, ""),
        assetUrl: `https://github.com/jfalava/manifold/releases/download/${newer}/${asset}`,
      });
    }
  });

  // The first v release is mirrored as a cli-v bridge with the same version.
  test.each([
    ["bridge first", ["cli-v0.7.0", "v0.7.0"]],
    ["v release first", ["v0.7.0", "cli-v0.7.0"]],
  ])("selects the v release over its cli-v bridge (%s)", async (_order, tags) => {
    const asset = "manifold-cli-linux-x64.zip";
    const fetcher = async () => Response.json(tags.map((tag) => releaseWithAssets(tag, asset)));

    await expect(latestCliRelease(asset, "manifold", fetcher)).resolves.toMatchObject({
      version: "0.7.0",
      assetUrl: `https://github.com/jfalava/manifold/releases/download/v0.7.0/${asset}`,
    });
  });

  test("refuses a release whose assets are not on this repository's release page", async () => {
    const asset = "manifold-cli-linux-x64.zip";

    const fetcher = async () =>
      Response.json([
        {
          draft: false,
          prerelease: false,
          tag_name: "cli-v0.3.0",
          assets: [
            { name: asset, browser_download_url: "https://example.test/archive" },
            {
              name: `${asset}.sha256`,
              browser_download_url: `https://github.com/jfalava/manifold/releases/download/cli-v0.3.0/${asset}.sha256`,
            },
          ],
        },
      ]);

    await expect(latestCliRelease(asset, "manifold", fetcher)).rejects.toThrow(
      "unexpected download URL: https://example.test/archive",
    );
  });

  describe("installRelease", () => {
    const archive = makeZip("manifold", "new binary");
    const checksum = createHash("sha256").update(archive).digest("hex");

    const release = {
      version: "0.3.0",
      assetUrl: "https://example.test/archive",
      checksumUrl: "https://example.test/checksum",
      executableName: "manifold",
    };

    const fetcher = async (input: string | URL | Request) =>
      requestHref(input).endsWith("/checksum")
        ? new Response(`${checksum}  manifold-cli.zip\n`)
        : new Response(Buffer.from(archive));

    test.skipIf(process.platform === "win32")("replaces the executable", async () => {
      const directory = mkdtempSync(join(tmpdir(), "manifold-upgrade-"));

      try {
        await installRelease(release, join(directory, "manifold"), fetcher);

        expect(readdirSync(directory)).toEqual(["manifold"]);
        expect(readFileSync(join(directory, "manifold"), "utf8")).toBe("new binary");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    test.skipIf(process.platform === "win32")(
      "leaves no temporary file behind when the swap fails",
      async () => {
        const directory = mkdtempSync(join(tmpdir(), "manifold-upgrade-"));
        // A directory at the target path makes the final rename fail.
        mkdirSync(join(directory, "manifold"));

        try {
          await expect(
            installRelease(release, join(directory, "manifold"), fetcher),
          ).rejects.toThrow(/rename/);

          expect(readdirSync(directory)).toEqual(["manifold"]);
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
    );
  });
});
