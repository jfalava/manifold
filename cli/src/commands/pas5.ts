/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalDateInEffect:off */
/** @effect-diagnostics nodeBuiltinImport:off */
/** @effect-diagnostics globalJsonInEffect:off */
import { cliError, newId, validateNonNegativeLimit } from "@/effect-kit";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { errorMessage, isFiniteNumber, MANIFOLD_USER_AGENT_HOME } from "@manifold/json";
import type { JsonObject } from "@manifold/json";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { fetchAniListRichEntries } from "@/anilist";
import type { AniListRichEntry } from "@/anilist";
import { resolveAniListToken } from "@/login/anilist";
import { buildPas5Zip, filterPas5Providers, parsePas5, pas5ArchiveFiles } from "@/pas5";
import type { Pas5Entities } from "@/pas5";
import {
  coreDataFromUnix,
  coreDataNow,
  deterministicUuid,
  infoStatusFor,
  LAST_READ_NEVER,
  mangaInfoKey,
  tabForStatus,
  TAB_ORDER,
} from "@/pas5-model";
import type { LibraryManga, LibraryTab, MangaInfo, SourceManga } from "@/pas5-model";
import {
  apiConfig,
  getRegistryCanonical,
  listRegistryRows,
  registryByAnilistId,
} from "@/commands/toolbox";
import type { RegistryRow } from "@/commands/toolbox";
import { abortFrame, closeFrame, createRun, frameDetail, makePhaseReporter, openFrame } from "@/ui";
import type { RunContext } from "@/ui";

const SOURCE_ID = "ManifoldSource";
const TRACKER_SOURCE_ID = "MANIFOLD";

// Reads record any Paperback source (provider = source ID lowercased). PAS5
// export still needs each source's original casing, so it only attaches these.
// Native source IDs and unmodified manga IDs verified against a device PAS5 export.
export const UPSTREAM_SOURCES = [
  { provider: "mangadex", sourceId: "MangaDex" },
  { provider: "kagane", sourceId: "Kagane" },
  { provider: "manganato", sourceId: "MangaNato" },
  { provider: "xcomic", sourceId: "XCOMIC" },
] as const;

const DEFAULT_BASE_HINT = "a real device export (*.pas5) — restore may REPLACE the library";

const parseSource = (value: string): "anilist" | "registry" => {
  if (value === "anilist" || value === "registry") {
    return value;
  }

  throw cliError(`--source: unknown source "${value}" (allowed: anilist, registry)`);
};

const parseTabsFlag = (value: string): readonly string[] | "none" | undefined => {
  if (value === "auto") {
    return undefined;
  }

  if (value === "none") {
    return "none";
  }

  const allowed = new Map(TAB_ORDER.map((name) => [name.toLowerCase(), name]));

  const names = value
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);

  if (names.length === 0) {
    throw cliError(`--tabs: no valid tab names in "${value}"`);
  }

  const tabs = new Set<string>();

  for (const name of names) {
    const tab = allowed.get(name);

    if (tab === undefined) {
      throw cliError(`--tabs: unknown tab "${name}" (allowed: ${[...allowed.keys()].join(", ")})`);
    }

    tabs.add(tab);
  }

  return [...tabs];
};

export interface GeneratedEntry {
  readonly library: LibraryManga;
  readonly sources: readonly SourceManga[];
  readonly infos: Record<string, MangaInfo>;
}

export interface Pas5Entry {
  readonly mediaId?: number;
  readonly status?: string;
  readonly title: string;
  readonly romajiTitle?: string;
  readonly nativeTitle?: string;
  readonly synonyms: readonly string[];
  readonly description?: string;
  readonly coverUrl?: string;
  readonly mediaStatus?: string;
  readonly averageScore?: number;
  readonly createdAt?: number;
  readonly canonicalId: string;
  readonly canonicalProvider: string;
  readonly canonicalProviderId: string;
}

export const pas5EntryFromAniList = (
  entry: AniListRichEntry,
  registryRow: RegistryRow | undefined,
): Pas5Entry => ({
  ...entry,
  canonicalId: registryRow?.id ?? `anilist:${entry.mediaId}`,
  canonicalProvider: "anilist",
  canonicalProviderId: String(entry.mediaId),
});

export const pas5EntryFromRegistry = (
  row: RegistryRow,
  canonical: Awaited<ReturnType<typeof getRegistryCanonical>>,
): Pas5Entry => ({
  status: row.state?.status,
  title: canonical.title || row.title,
  synonyms: canonical.aliases,
  description: canonical.metadata?.description,
  coverUrl: canonical.metadata?.coverUrl,
  mediaStatus: canonical.metadata?.status,
  createdAt: Math.floor(row.createdAt / 1000),
  canonicalId: row.id,
  canonicalProvider: canonical.provider,
  canonicalProviderId: canonical.providerId,
});

const thumbnailUrlFor = (value: string | undefined): string => {
  const coverUrl = value?.trim() ?? "";
  const cover = URL.parse(coverUrl);

  // Paperback decodes this as a URL; an empty string rejects the entire backup.
  return cover?.protocol === "https:" || cover?.protocol === "http:"
    ? coverUrl
    : `${MANIFOLD_USER_AGENT_HOME}/android-chrome-512x512.png`;
};

const buildMangaInfo = (entry: Pas5Entry, additionalInfo: Record<string, string>): MangaInfo => {
  const secondary = new Set<string>();

  if (entry.romajiTitle && entry.romajiTitle !== entry.title) {
    secondary.add(entry.romajiTitle);
  }

  if (entry.nativeTitle && entry.nativeTitle !== entry.title) {
    secondary.add(entry.nativeTitle);
  }

  for (const synonym of entry.synonyms) {
    secondary.add(synonym);
  }

  secondary.delete(entry.title);

  return {
    synopsis: entry.description ?? "",
    status: infoStatusFor(entry.mediaStatus),
    contentType: "comic",
    tagGroups: [],
    additionalInfo,
    schemaVersion: 1,
    primaryTitle: entry.title,
    artworkUrls: [],
    thumbnailUrl: thumbnailUrlFor(entry.coverUrl),
    contentRating: "SAFE",
    rating: isFiniteNumber(entry.averageScore) ? entry.averageScore / 100 : 0,
    secondaryTitles: [...secondary],
  };
};

const makeSourceManga = (sourceId: string, mangaId: string, infoId: string): SourceManga => ({
  // Uppercase, matching native device exports: the user-verified restore test
  // archive has uppercase source+library UUIDs, while lowercase generator
  // output was implicated in Paperback duplicate objects (memories 1202/1203).
  id: newId().toUpperCase(),
  sourceId,
  schemaVersion: 1,
  mangaId,
  mangaInfo: { id: infoId, type: "__MANGA_INFO_V5" },
});

const upstreamEntitiesForEntry = (
  entry: Pas5Entry,
  registryRow: RegistryRow | undefined,
): Pick<GeneratedEntry, "sources" | "infos"> => {
  const sources: SourceManga[] = [];
  const infos: Record<string, MangaInfo> = {};

  for (const upstream of UPSTREAM_SOURCES) {
    const externalId = registryRow?.providers.find(
      (provider) => provider.provider === upstream.provider,
    )?.externalId;

    if (!externalId) {
      continue;
    }

    const infoId = mangaInfoKey(upstream.sourceId, externalId);
    sources.push(makeSourceManga(upstream.sourceId, externalId, infoId));
    infos[infoId] = buildMangaInfo(entry, {});
  }

  return { sources, infos };
};

export const hasUpstreamProvider = (registryRow: RegistryRow | undefined): boolean =>
  UPSTREAM_SOURCES.some((upstream) =>
    registryRow?.providers.some((provider) => provider.provider === upstream.provider),
  );

export const buildEntitiesForEntry = (
  entry: Pas5Entry,
  registryRow: RegistryRow | undefined,
  sharedTabs: ReadonlyMap<string, LibraryTab>,
): GeneratedEntry => {
  const mangaId = registryRow?.id ?? entry.canonicalId;

  const trackerInfo = buildMangaInfo(entry, {
    "Canonical ID": mangaId,
    "Canonical provider": entry.canonicalProvider,
    "Canonical provider ID": entry.canonicalProviderId,
    ...(entry.canonicalProvider === "anilist" && { "AniList ID": entry.canonicalProviderId }),
  });

  const trackerInfoId = mangaInfoKey(TRACKER_SOURCE_ID, mangaId);
  const upstream = upstreamEntitiesForEntry(entry, registryRow);

  const sources: SourceManga[] = [
    ...upstream.sources,
    makeSourceManga(TRACKER_SOURCE_ID, mangaId, trackerInfoId),
  ];

  const tabName = tabForStatus(entry.status ?? "");
  const tab = tabName === undefined ? undefined : sharedTabs.get(tabName);
  const libraryTabs = tab ? [tab] : [];

  // Match the uppercase LibraryManga UUID representation in native device exports.
  const libraryId = newId().toUpperCase();

  return {
    library: {
      schemaVersion: 1,
      attachedSources: sources.map((source) => ({
        id: source.id,
        type: "__SOURCE_MANGA_V5",
      })),
      lastUpdated: coreDataNow(),
      dateBookmarked:
        entry.createdAt !== undefined ? coreDataFromUnix(entry.createdAt) : coreDataNow(),
      lastRead: LAST_READ_NEVER,
      id: libraryId,
      libraryTabs,
    },
    sources,
    infos: {
      ...upstream.infos,
      [trackerInfoId]: trackerInfo,
    },
  };
};

export const matchingBaseLibraryIds = (
  base: Pas5Entities,
  entry: Pas5Entry,
  registryRow: RegistryRow | undefined,
): readonly string[] => {
  const canonicalId = registryRow?.id ?? entry.canonicalId;
  const fallbackId = entry.mediaId === undefined ? undefined : `anilist:${entry.mediaId}`;

  const providerIds = new Map<string, string>(
    UPSTREAM_SOURCES.flatMap((upstream) => {
      const externalId = registryRow?.providers.find(
        (provider) => provider.provider === upstream.provider,
      )?.externalId;

      return externalId ? [[upstream.sourceId, externalId] as const] : [];
    }),
  );

  return Object.entries(base.__LIBRARY_MANGA_V5)
    .filter(([, library]) =>
      library.attachedSources.some((reference) => {
        const source = base.__SOURCE_MANGA_V5[reference.id];

        if (!source) {
          return false;
        }

        if (source.mangaId === canonicalId || source.mangaId === fallbackId) {
          return true;
        }

        if (providerIds.get(source.sourceId) === source.mangaId) {
          return true;
        }

        const info = base.__MANGA_INFO_V5[source.mangaInfo.id];

        if (!info) {
          return false;
        }

        if (canonicalId !== undefined && info.additionalInfo?.["Canonical ID"] === canonicalId) {
          return true;
        }

        const providerId =
          info.additionalInfo?.["Canonical provider"] === entry.canonicalProvider
            ? info.additionalInfo?.["Canonical provider ID"]
            : undefined;

        return providerId === entry.canonicalProviderId;
      }),
    )
    .map(([libraryId]) => libraryId);
};

export interface ExistingUpstreamResult extends Pick<GeneratedEntry, "sources" | "infos"> {
  readonly library: LibraryManga;
  readonly conflicts: number;
}

export const migrateLibrarySources = (
  base: Pas5Entities,
  libraryId: string,
  entry: Pas5Entry,
  registryRow: RegistryRow | undefined,
  sharedTabs: ReadonlyMap<string, LibraryTab> = new Map(),
): ExistingUpstreamResult => {
  const library = base.__LIBRARY_MANGA_V5[libraryId];

  if (!library) {
    throw cliError(`Missing base library entry ${libraryId}`);
  }

  const attached = library.attachedSources
    .map((reference) => base.__SOURCE_MANGA_V5[reference.id])
    .filter((source): source is SourceManga => source !== undefined);

  const upstream = upstreamEntitiesForEntry(entry, registryRow);
  const mangaId = registryRow?.id ?? entry.canonicalId;
  const trackerInfoId = mangaInfoKey(TRACKER_SOURCE_ID, mangaId);
  const tracker = makeSourceManga(TRACKER_SOURCE_ID, mangaId, trackerInfoId);
  // Only current registry rows can authorize a replacement tracker binding.
  const candidates = [...upstream.sources, ...(registryRow ? [tracker] : [])];

  const candidateInfos = {
    ...upstream.infos,
    [trackerInfoId]: buildMangaInfo(entry, {
      "Canonical ID": mangaId,
      "Canonical provider": entry.canonicalProvider,
      "Canonical provider ID": entry.canonicalProviderId,
      ...(entry.canonicalProvider === "anilist" && { "AniList ID": entry.canonicalProviderId }),
    }),
  };

  const sources: SourceManga[] = [];
  const infos: Record<string, MangaInfo> = {};
  let conflicts = 0;

  for (const candidate of candidates) {
    const sameSource = attached.filter((source) => source.sourceId === candidate.sourceId);

    if (sameSource.some((source) => source.mangaId === candidate.mangaId)) {
      continue;
    }

    if (sameSource.length > 0 && candidate.sourceId !== TRACKER_SOURCE_ID) {
      conflicts++;
      continue;
    }

    sources.push(candidate);
    const info = candidateInfos[candidate.mangaInfo.id];

    if (info) {
      infos[candidate.mangaInfo.id] = info;
    }
  }

  const retainedReferences = library.attachedSources.filter((reference) => {
    const source = base.__SOURCE_MANGA_V5[reference.id];

    return (
      source?.sourceId !== SOURCE_ID &&
      !(registryRow && source?.sourceId === TRACKER_SOURCE_ID && source.mangaId !== registryRow.id)
    );
  });

  const tabName = tabForStatus(entry.status ?? "");
  const tab = tabName === undefined ? undefined : sharedTabs.get(tabName);
  const libraryTabs = library.libraryTabs.length === 0 && tab ? [tab] : library.libraryTabs;

  return {
    library: {
      ...library,
      libraryTabs,
      attachedSources: [
        ...retainedReferences,
        ...sources.map((source) => ({
          id: source.id,
          type: "__SOURCE_MANGA_V5" as const,
        })),
      ],
      lastUpdated:
        sources.length > 0 ||
        retainedReferences.length !== library.attachedSources.length ||
        libraryTabs !== library.libraryTabs
          ? coreDataNow()
          : library.lastUpdated,
    },
    sources,
    infos,
    conflicts,
  };
};

export interface SourceFreeResult {
  readonly entities: Pas5Entities;
  readonly removedLegacySources: number;
  readonly removedProviderlessLibraries: number;
}

export const sourceFreeEntities = (
  base: Pas5Entities | undefined,
  updates: Pas5Entities,
): SourceFreeResult => {
  const filtered = filterPas5Providers(
    {
      ...base,
      ...updates,
      __LIBRARY_MANGA_V5: { ...base?.__LIBRARY_MANGA_V5, ...updates.__LIBRARY_MANGA_V5 },
      __SOURCE_MANGA_V5: { ...base?.__SOURCE_MANGA_V5, ...updates.__SOURCE_MANGA_V5 },
      __MANGA_INFO_V5: { ...base?.__MANGA_INFO_V5, ...updates.__MANGA_INFO_V5 },
    },
    new Set(["Comix"]),
  );

  // Like unreferenced valid sources below, unreferenced malformed leftovers are not carried forward.
  const { unvalidated: _unreferenced, ...kept } = filtered;
  const libraries = filtered.__LIBRARY_MANGA_V5;
  const allSources = filtered.__SOURCE_MANGA_V5;
  const allInfos = filtered.__MANGA_INFO_V5;

  const sources = Object.fromEntries(
    Object.entries(allSources).filter(([, source]) => source.sourceId !== SOURCE_ID),
  );

  const sourceFreeLibraries = Object.fromEntries(
    Object.entries(libraries).map(([id, library]) => [
      // Also repair library UUIDs emitted by older generator versions in --base.
      id.toUpperCase(),
      {
        ...library,
        id: library.id.toUpperCase(),
        attachedSources: library.attachedSources.filter((reference) => reference.id in sources),
      },
    ]),
  );

  const retainedLibraries = Object.fromEntries(
    Object.entries(sourceFreeLibraries).filter(([, library]) => library.attachedSources.length > 0),
  );

  const usedSourceIds = new Set(
    Object.values(retainedLibraries).flatMap((library) =>
      library.attachedSources.map((reference) => reference.id),
    ),
  );

  const retainedSources = Object.fromEntries(
    Object.entries(sources).filter(([id]) => usedSourceIds.has(id)),
  );

  const usedInfoIds = new Set(Object.values(retainedSources).map((source) => source.mangaInfo.id));

  const retainedInfos = Object.fromEntries(
    Object.entries(allInfos)
      .filter(([id]) => usedInfoIds.has(id))
      .map(([id, info]) => [id, { ...info, thumbnailUrl: thumbnailUrlFor(info.thumbnailUrl) }]),
  );

  return {
    entities: {
      ...kept,
      __LIBRARY_MANGA_V5: retainedLibraries,
      __SOURCE_MANGA_V5: retainedSources,
      __MANGA_INFO_V5: retainedInfos,
    },
    removedLegacySources: Object.keys(allSources).length - Object.keys(sources).length,
    removedProviderlessLibraries:
      Object.keys({ ...base?.__LIBRARY_MANGA_V5, ...updates.__LIBRARY_MANGA_V5 }).length -
      Object.keys(retainedLibraries).length,
  };
};

/**
 * Writes an archive through a temporary file, so a failed write never leaves a
 * truncated backup at `path` or damages a file that was already there.
 */
const writeArchive = (path: string, bytes: Uint8Array): void => {
  const partial = `${path}.partial`;

  mkdirSync(dirname(path), { recursive: true });

  try {
    writeFileSync(partial, bytes);
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
};

/** Default `pas5 create` file name. No colons: Finder, iOS Files and Windows reject or rewrite them. */
export const defaultPas5OutName = (date: Date): string =>
  `Paperback-Generated.${date.toISOString().slice(0, 19).replace("T", ".").replaceAll(":", "-")}.pas5`;

export const pas5FilterCommand = Command.make("filter", {
  input: Flag.String("input").pipe(
    Flag.withDescription("Existing .pas5 archive to filter offline."),
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription("Filtered archive path (must differ from input)."),
  ),
  apply: Flag.Boolean("apply").pipe(Flag.withDefault(false)),
  excludeMangadex: Flag.Boolean("exclude-mangadex").pipe(Flag.withDefault(false)),
  excludeSource: Flag.String("exclude-source").pipe(
    Flag.withDefault(""),
    Flag.withDescription("Comma-separated source IDs to exclude."),
  ),
  excludeTracker: Flag.Boolean("exclude-tracker").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription(
    "Isolate PAS5 providers without fetching AniList or registry data; tracker-only entries are retained.",
  ),
  Command.withHandler(({ input, out, apply, excludeMangadex, excludeSource, excludeTracker }) =>
    Effect.tryPromise({
      try: async () => {
        const excluded = new Set([
          ...(excludeMangadex ? ["MangaDex"] : []),
          ...excludeSource
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean),
          ...(excludeTracker ? ["MANIFOLD"] : []),
        ]);

        if (excluded.size === 0) {
          throw cliError(
            "Exclude providers with --exclude-source, --exclude-mangadex, or --exclude-tracker.",
          );
        }

        if (resolve(input) === resolve(out)) {
          throw cliError("--out must differ from --input; keep the original backup.");
        }

        const original = await parsePas5(readFileSync(input));
        const filtered = filterPas5Providers(original, excluded);
        const count = Object.keys(filtered.__LIBRARY_MANGA_V5).length;
        openFrame("pas5 filter");
        frameDetail(
          `Libraries retained: ${count}; omitted without remaining attachments: ${Object.keys(original.__LIBRARY_MANGA_V5).length - count}`,
        );
        frameDetail(`Excluded providers: ${[...excluded].join(", ")}`);

        if (!apply) {
          closeFrame(`Dry-run complete. Re-run with --apply to write ${out}`);

          return;
        }

        writeArchive(out, buildPas5Zip(pas5ArchiveFiles(filtered)));
        closeFrame(`Wrote ${out}`);
        frameDetail(
          "After restoring, run Paperback database repair and verify a title stays categorized after reopening.",
        );
      },
      catch: (cause) => cliError(errorMessage(cause)),
    }),
  ),
);

export const pas5CreateCommand = Command.make("create", {
  source: Flag.String("source").pipe(Flag.withDescription("Input source: anilist or registry.")),
  apply: Flag.Boolean("apply").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Write the .pas5 archive (default: dry-run report only)."),
  ),
  tabs: Flag.String("tabs").pipe(
    Flag.withDefault("auto"),
    Flag.withDescription(
      "Library tabs: auto | none | comma-list of reading,paused,dropped,completed,planning.",
    ),
  ),
  base: Flag.String("base").pipe(
    Flag.optional,
    Flag.withDescription(`Seed from an existing .pas5 export (${DEFAULT_BASE_HINT}).`),
  ),
  out: Flag.String("out").pipe(
    Flag.optional,
    Flag.withDescription("Output path (default Paperback-Generated.<date>.<time>.pas5)."),
  ),
  limit: Flag.Int("limit").pipe(
    Flag.optional,
    Flag.withDescription(
      "Only generate the first N titles (canary testing — pairs well with --base).",
    ),
  ),
  anilistToken: Flag.String("anilist-token").pipe(
    Flag.optional,
    Flag.withDescription(
      "AniList access token override. Prefer login anilist (keychain) or MANIFOLD_ANILIST_TOKEN.",
    ),
  ),
  apiOrigin: Flag.String("api-origin").pipe(
    Flag.optional,
    Flag.withDescription("Personal API origin for registry UUID resolution."),
  ),
  apiToken: Flag.String("api-token").pipe(
    Flag.optional,
    Flag.withDescription("Falls back to MANIFOLD_TOKEN."),
  ),
}).pipe(
  Command.withDescription(
    "Generate a source-free Paperback .pas5 backup from AniList or the canonical registry.",
  ),
  Command.withHandler(
    ({ source: sourceFlag, apply, tabs, base, out, limit, anilistToken, apiOrigin, apiToken }) =>
      Effect.gen(function* () {
        validateNonNegativeLimit(Option.getOrUndefined(limit));

        const baseFile = Option.getOrUndefined(base);
        const outFile = Option.getOrUndefined(out);

        if (
          baseFile !== undefined &&
          outFile !== undefined &&
          resolve(baseFile) === resolve(outFile)
        ) {
          return yield* cliError("--out must differ from --base; keep the original backup.");
        }

        const source = yield* Effect.try({
          try: () => parseSource(sourceFlag),
          catch: (cause) => cliError(errorMessage(cause)),
        });

        const token =
          source === "anilist"
            ? ((yield* Effect.tryPromise(() =>
                resolveAniListToken(Option.getOrUndefined(anilistToken)),
              )) ?? "")
            : "";

        if (source === "anilist" && !token) {
          return yield* cliError(
            "Missing AniList token: run login anilist, pass --anilist-token, or set MANIFOLD_ANILIST_TOKEN.",
          );
        }

        const tabFilter = yield* Effect.try({
          try: () => parseTabsFlag(tabs),
          catch: (cause) => cliError(errorMessage(cause)),
        });

        interface ScanCtx extends RunContext {
          entries: readonly Pas5Entry[];
          registry: Map<string, RegistryRow>;
          base?: Pas5Entities;
        }

        const scan: ScanCtx = yield* Effect.tryPromise({
          try: async () => {
            openFrame(`pas5 create --source ${source}`);
            let fetchedEntries: readonly Pas5Entry[] = [];
            let registry = new Map<string, RegistryRow>();
            let baseEntities: Pas5Entities | undefined;
            const config = await apiConfig(apiOrigin, apiToken);

            const tasks: Parameters<typeof createRun<JsonObject>>[0] =
              source === "anilist"
                ? [
                    {
                      title: "Fetch AniList manga list",
                      task: async (_, task) => {
                        const [entries, rows] = await Promise.all([
                          fetchAniListRichEntries(token),
                          registryByAnilistId(config),
                        ]);

                        registry = rows;
                        fetchedEntries = entries.map((entry) =>
                          pas5EntryFromAniList(entry, registry.get(String(entry.mediaId))),
                        );
                        makePhaseReporter(task).note(
                          `${fetchedEntries.length} list entries fetched.`,
                        );
                      },
                    },
                  ]
                : [
                    {
                      title: "Fetch canonical registry",
                      task: async (_, task) => {
                        const reporter = makePhaseReporter(task);
                        reporter.item("Listing registry entries");
                        const rows = await listRegistryRows(config);
                        const activeRows = rows.filter((row) => !row.tombstoned);
                        const limitValue = Option.getOrUndefined(limit);

                        const selectedRows =
                          limitValue === undefined ? activeRows : activeRows.slice(0, limitValue);

                        const entries: Pas5Entry[] = [];

                        const allowedTabs = tabFilter ?? TAB_ORDER;
                        let hydrated = 0;

                        const needsMetadata = (row: RegistryRow): boolean => {
                          // Base matches are enriched before new-import eligibility checks.
                          if (baseEntities) {
                            return true;
                          }

                          const tab = tabForStatus(row.state?.status ?? "");

                          return (
                            hasUpstreamProvider(row) &&
                            (allowedTabs === "none" ||
                              (tab !== undefined && allowedTabs.includes(tab)))
                          );
                        };

                        const metadataCount = selectedRows.filter(needsMetadata).length;
                        reporter.note(
                          `${selectedRows.length} active registry entries selected; ${metadataCount} need live metadata.`,
                        );
                        reporter.progress(0, metadataCount);

                        for (const row of selectedRows) {
                          registry.set(row.id, row);

                          // Keep skipped entries in the scan so the final counters stay accurate.
                          let canonical: Awaited<ReturnType<typeof getRegistryCanonical>> = {
                            ...row,
                            aliases: [],
                          };

                          if (needsMetadata(row)) {
                            reporter.item(row.title);
                            canonical = await getRegistryCanonical(config, row.id);
                            reporter.progress(++hydrated, metadataCount);
                          }

                          entries.push(pas5EntryFromRegistry(row, canonical));
                        }

                        fetchedEntries = entries;
                        reporter.note(`${fetchedEntries.length} active registry entries fetched.`);
                      },
                    },
                  ];

            const run = createRun<JsonObject>(tasks);
            const basePath = Option.getOrUndefined(base);

            if (basePath !== undefined) {
              const baseTasks: Parameters<typeof createRun<JsonObject>>[0] = [
                {
                  title: "Read base archive",
                  task: async (_, task) => {
                    const parsed = await parsePas5(readFileSync(basePath));
                    baseEntities = parsed;
                    makePhaseReporter(task).note(
                      `${Object.keys(parsed.__LIBRARY_MANGA_V5).length} existing library entries.`,
                    );
                  },
                },
              ];

              const baseRun = createRun<JsonObject>(baseTasks);

              try {
                await baseRun.run();
              } catch (error) {
                abortFrame();
                throw error;
              }
            }

            try {
              await run.run();
            } catch (error) {
              abortFrame();
              throw error;
            }

            return {
              entries: fetchedEntries,
              registry,
              ...(baseEntities && { base: baseEntities }),
            };
          },
          catch: (cause) => cliError(errorMessage(cause)),
        });

        const allowedTabs = tabFilter === "none" ? [] : (tabFilter ?? TAB_ORDER);

        // Paperback groups libraryTabs by id, not name — every entry must
        // reference THE SAME tab object per collection. Reuse ids from the
        // base export where present so restored entries land in the user's
        // existing tabs; mint one stable id per new tab for this run.
        const sharedTabs = new Map<string, { name: string; sortOrder: number; id: string }>();
        const baseTabs = new Map<string, { name: string; sortOrder: number; id: string }>();

        if (scan.base) {
          for (const lib of Object.values(scan.base.__LIBRARY_MANGA_V5)) {
            for (const tab of lib.libraryTabs) {
              if (!baseTabs.has(tab.name)) {
                baseTabs.set(tab.name, tab);
              }
            }
          }
        }

        for (const [index, name] of allowedTabs.entries()) {
          const existing = baseTabs.get(name);
          sharedTabs.set(
            name,
            existing ?? {
              name,
              sortOrder: index,
              id: deterministicUuid(`paperback-tab:${name}`),
            },
          );
        }

        const entities: Pas5Entities = {
          __LIBRARY_MANGA_V5: {},
          __SOURCE_MANGA_V5: {},
          __MANGA_INFO_V5: {},
        };

        let skippedExisting = 0;
        let skippedByTabs = 0;
        let unresolvedUuid = 0;
        let withoutContentProvider = 0;
        let totalGenerated = 0;
        let enrichedExisting = 0;
        let upstreamAttachments = 0;
        let providerConflicts = 0;
        let ambiguousBaseEntries = 0;
        const limitValue = Option.getOrUndefined(limit);
        const tabCounts = new Map<string, number>(allowedTabs.map((t) => [t, 0]));

        for (const entry of scan.entries) {
          if (limitValue !== undefined && totalGenerated >= limitValue) {
            break;
          }

          const registryRow =
            source === "registry"
              ? scan.registry.get(entry.canonicalId)
              : entry.mediaId === undefined
                ? undefined
                : scan.registry.get(String(entry.mediaId));

          const baseEntities = scan.base;

          const [libraryId, ...otherLibraries] = baseEntities
            ? matchingBaseLibraryIds(baseEntities, entry, registryRow)
            : [];

          if (baseEntities && libraryId !== undefined) {
            skippedExisting++;

            if (otherLibraries.length > 0) {
              ambiguousBaseEntries++;
              continue;
            }

            const enriched = migrateLibrarySources(
              baseEntities,
              libraryId,
              entry,
              registryRow,
              sharedTabs,
            );

            providerConflicts += enriched.conflicts;

            if (!hasUpstreamProvider(registryRow)) {
              withoutContentProvider++;
            }

            if (
              enriched.sources.length > 0 ||
              enriched.library.attachedSources.length !==
                baseEntities.__LIBRARY_MANGA_V5[libraryId]?.attachedSources.length ||
              enriched.library.libraryTabs !==
                baseEntities.__LIBRARY_MANGA_V5[libraryId]?.libraryTabs
            ) {
              entities.__LIBRARY_MANGA_V5[libraryId] = enriched.library;

              for (const attachment of enriched.sources) {
                entities.__SOURCE_MANGA_V5[attachment.id] = attachment;
              }

              Object.assign(entities.__MANGA_INFO_V5, enriched.infos);
              enrichedExisting++;
              upstreamAttachments += enriched.sources.filter((attachment) =>
                UPSTREAM_SOURCES.some((upstream) => upstream.sourceId === attachment.sourceId),
              ).length;
            }

            continue;
          }

          // --tabs doubles as an import filter: titles whose status maps to
          // a collection you excluded are not imported at all ("none" keeps
          // everything, tab-less).
          const entryTab = tabForStatus(entry.status ?? "");

          if (tabFilter !== "none" && (entryTab === undefined || !sharedTabs.has(entryTab))) {
            skippedByTabs++;
            continue;
          }

          if (!registryRow) {
            unresolvedUuid++;
            continue;
          }

          if (!hasUpstreamProvider(registryRow)) {
            withoutContentProvider++;
            continue;
          }

          const generated = buildEntitiesForEntry(entry, registryRow, sharedTabs);

          for (const attachment of generated.sources) {
            entities.__SOURCE_MANGA_V5[attachment.id] = attachment;
          }

          Object.assign(entities.__MANGA_INFO_V5, generated.infos);
          entities.__LIBRARY_MANGA_V5[generated.library.id] = generated.library;
          upstreamAttachments += generated.sources.filter((attachment) =>
            UPSTREAM_SOURCES.some((upstream) => upstream.sourceId === attachment.sourceId),
          ).length;
          totalGenerated++;

          for (const tab of generated.library.libraryTabs) {
            tabCounts.set(tab.name, (tabCounts.get(tab.name) ?? 0) + 1);
          }
        }

        const sourceFree = sourceFreeEntities(scan.base, entities);

        const lines = [
          `${source === "anilist" ? "AniList titles" : "Registry entries"}: ${scan.entries.length}`,
          `New library entries: ${totalGenerated}`,
          `Existing library entries enriched: ${enrichedExisting}`,
          `Native content attachments added: ${upstreamAttachments}`,
          `Skipped (already in base): ${skippedExisting}`,
          `Skipped (status excluded by --tabs): ${skippedByTabs}`,
          `Skipped (without registry UUID): ${unresolvedUuid}`,
          `Skipped (without content provider in registry): ${withoutContentProvider}`,
          `Base libraries removed after source cleanup: ${sourceFree.removedProviderlessLibraries}`,
          `ManifoldSource attachments removed: ${sourceFree.removedLegacySources}`,
          `Base provider conflicts (left unchanged): ${providerConflicts}`,
          `Ambiguous base matches (left unchanged): ${ambiguousBaseEntries}`,
        ];

        for (const [tab, count] of tabCounts) {
          lines.push(`  ${tab}: ${count}`);
        }

        const outPath = Option.getOrUndefined(out) ?? defaultPas5OutName(new Date());

        if (!apply) {
          for (const line of lines) {
            frameDetail(line);
          }

          closeFrame(`Dry-run complete. Re-run with --apply to write ${outPath}`);

          return;
        }

        const merged = pas5ArchiveFiles(sourceFree.entities);

        for (const line of lines) {
          frameDetail(line);
        }

        yield* Effect.tryPromise({
          try: async () => {
            writeArchive(outPath, buildPas5Zip(merged));
            frameDetail(
              "After restoring, run Paperback database repair and verify a title stays categorized after reopening.",
            );
            closeFrame(`Wrote ${outPath}`);
          },
          catch: (cause) => cliError(errorMessage(cause)),
        });
      }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
  ),
);

export const pas5Command = Command.make("pas5").pipe(
  Command.withDescription("Create and inspect Paperback .pas5 archives."),
  Command.withSubcommands([pas5CreateCommand, pas5FilterCommand]),
);
