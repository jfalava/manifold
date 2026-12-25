/** What the `*-cli` tests import from the bundle that `bundle-cli.ts` builds. */
export { BunServices } from "@effect/platform-bun";
export { Effect } from "effect";
export { Command } from "effect/cli";

export { makeRootCommand } from "@/cli";
export { al2malCommand } from "@/commands/al2mal";
export { wipeAlMangaCommand } from "@/commands/anilist/wipe-manga";
export { wipeMalMangaCommand } from "@/commands/mal/wipe-manga";
export { buildEntitiesForEntry, pas5EntryFromRegistry } from "@/commands/pas5";
export { opsCommand } from "@/commands/toolbox";
export { buildPas5Zip, parsePas5 } from "@/pas5";
export { openRegistryReport } from "@/registry-report";
