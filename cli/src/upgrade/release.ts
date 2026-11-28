/** @effect-diagnostics asyncFunction:off */
import { Option, Schema } from "effect";

import { isNewerVersion } from "@/upgrade/version";

const RELEASES_URL = "https://api.github.com/repos/jfalava/manifold/releases?per_page=30";

/** Release assets are downloaded only from this repository's release page. */
const RELEASE_DOWNLOAD_PREFIX = "https://github.com/jfalava/manifold/releases/download/";

const GitHubAssetSchema = Schema.Struct({
  name: Schema.String,
  browser_download_url: Schema.String,
});

const GitHubReleaseSchema = Schema.Struct({
  draft: Schema.Boolean,
  prerelease: Schema.Boolean,
  tag_name: Schema.String,
  assets: Schema.Array(GitHubAssetSchema),
});

type GitHubRelease = Schema.Schema.Type<typeof GitHubReleaseSchema>;

type GitHubAsset = Schema.Schema.Type<typeof GitHubAssetSchema>;

interface SelectedReleaseAsset {
  asset: GitHubAsset;
  checksum: GitHubAsset;
}

interface SelectedCliRelease {
  release: GitHubRelease;
  assets: SelectedReleaseAsset;
}

const ReleaseListSchema = Schema.Array(Schema.Unknown);
const decodeReleaseList = Schema.decodeUnknownOption(ReleaseListSchema);
const decodeGitHubRelease = Schema.decodeUnknownOption(GitHubReleaseSchema);

export interface CliRelease {
  version: string;
  assetUrl: string;
  checksumUrl: string;
  executableName: string;
}

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const selectReleaseAsset = (
  release: GitHubRelease,
  assetName: string,
): SelectedReleaseAsset | undefined => {
  const archive = release.assets.find((asset) => asset.name === assetName);

  if (!archive) {
    return undefined;
  }

  const checksum = release.assets.find((asset) => asset.name === `${archive.name}.sha256`);

  return checksum ? { asset: archive, checksum } : undefined;
};

// Releases are tagged v<version>; releases up to 0.6.1 were tagged cli-v<version>.
// Both are read so the newest version wins whichever prefix it has. The first v release
// also has a cli-v bridge with the same version and assets; the v release wins that tie.
const CLI_TAG = /^(?:cli-)?v(\d+\.\d+\.\d+)$/;

const releaseVersion = (tagName: string): string => tagName.replace(CLI_TAG, "$1");

const outranks = (candidate: GitHubRelease, current: GitHubRelease): boolean => {
  if (isNewerVersion(candidate.tag_name, current.tag_name)) {
    return true;
  }

  return (
    !isNewerVersion(current.tag_name, candidate.tag_name) && candidate.tag_name.startsWith("v")
  );
};

const newestRelease = (releases: ReadonlyArray<GitHubRelease>): GitHubRelease | undefined =>
  releases.reduce<GitHubRelease | undefined>(
    (newest, candidate) => (!newest || outranks(candidate, newest) ? candidate : newest),
    undefined,
  );

const newestReleaseWithAsset = (
  releases: ReadonlyArray<GitHubRelease>,
  assetName: string,
): SelectedCliRelease | undefined =>
  releases.reduce<SelectedCliRelease | undefined>((newest, candidate) => {
    const assets = selectReleaseAsset(candidate, assetName);

    if (!assets || (newest && !outranks(candidate, newest.release))) {
      return newest;
    }

    return { release: candidate, assets };
  }, undefined);

export const latestCliRelease = async (
  assetName: string,
  executableName: string,
  fetcher: Fetcher = fetch,
): Promise<CliRelease> => {
  const response = await fetcher(RELEASES_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "manifold-cli",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(`GitHub release check failed with HTTP ${response.status}.`);
  }

  const body = decodeReleaseList(await response.json());

  if (Option.isNone(body)) {
    throw new Error("GitHub returned an invalid releases response.");
  }

  const releases = body.value.flatMap((candidate) => {
    const decoded = decodeGitHubRelease(candidate);

    if (Option.isNone(decoded)) {
      return [];
    }

    return [decoded.value];
  });

  const stableReleases = releases.filter(
    (candidate) => !candidate.draft && !candidate.prerelease && CLI_TAG.test(candidate.tag_name),
  );

  const release = newestRelease(stableReleases);

  if (!release) {
    throw new Error("No stable manifold CLI release was found.");
  }

  const selected = newestReleaseWithAsset(stableReleases, assetName);

  if (!selected) {
    throw new Error(`Release ${release.tag_name} does not contain ${assetName} and its checksum.`);
  }

  for (const { browser_download_url: url } of [selected.assets.asset, selected.assets.checksum]) {
    if (!url.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
      throw new Error(
        `Release ${selected.release.tag_name} lists an unexpected download URL: ${url}`,
      );
    }
  }

  return {
    version: releaseVersion(selected.release.tag_name),
    assetUrl: selected.assets.asset.browser_download_url,
    checksumUrl: selected.assets.checksum.browser_download_url,
    executableName,
  };
};
