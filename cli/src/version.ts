import packageJson from "../package.json" with { type: "json" };

/** Semantic version from cli/package.json (release tags are vX.Y.Z; cli-vX.Y.Z up to 0.6.1). */
export const CLI_VERSION: string = packageJson.version;
