/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalDate:off */
/** @effect-diagnostics globalJson:off */
/** @effect-diagnostics nodeBuiltinImport:off */
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import type { AniListRichEntry } from "../src/anilist";
import {
  buildEntitiesForEntry as buildEntitiesForEntrySource,
  defaultPas5OutName,
  hasUpstreamProvider,
  matchingBaseLibraryIds,
  migrateLibrarySources as migrateLibrarySourcesSource,
  pas5EntryFromAniList,
  pas5EntryFromRegistry,
  sourceFreeEntities as sourceFreeEntitiesSource,
} from "../src/commands/pas5";
import type { Pas5Entry } from "../src/commands/pas5";
import type { RegistryRow } from "../src/commands/toolbox";
import {
  buildPas5Zip,
  filterPas5Providers as filterPas5ProvidersSource,
  parsePas5 as parsePas5Source,
  pas5ArchiveFiles,
} from "../src/pas5";
import { readZipText } from "../src/pas5-zip";
import type {
  LibraryManga,
  LibraryTab,
  MangaInfo,
  Pas5Entities,
  SourceManga,
} from "../src/pas5-model";
import type { JsonObject } from "@manifold/json";
import { arrayAt, asObject, objectAt, parseJsonObject, required } from "./support/report";

interface TestGeneratedEntry {
  readonly library: LibraryManga;
  readonly sources: readonly SourceManga[];
  readonly infos: Record<string, MangaInfo>;
}

interface TestExistingUpstreamResult {
  readonly library: LibraryManga;
  readonly sources: readonly SourceManga[];
  readonly infos: Record<string, MangaInfo>;
  readonly conflicts: number;
}

interface TestSourceFreeResult {
  readonly entities: Pas5Entities;
  readonly removedLegacySources: number;
  readonly removedProviderlessLibraries: number;
}

// Typed views of the functions under test. Their declared result types reach `@/` path-alias
// imports, which oxlint's type-aware pass does not resolve for test files; tsrs checks each
// annotation against the real signature.
const parsePas5: (buffer: Buffer) => Promise<Pas5Entities> = parsePas5Source;

const filterPas5Providers: (
  archive: Pas5Entities,
  excludedSourceIds: ReadonlySet<string>,
) => Pas5Entities = filterPas5ProvidersSource;

const buildEntitiesForEntry: (
  entry: Pas5Entry,
  registryRow: RegistryRow | undefined,
  sharedTabs: ReadonlyMap<string, LibraryTab>,
) => TestGeneratedEntry = buildEntitiesForEntrySource;

const migrateLibrarySources: (
  base: Pas5Entities,
  libraryId: string,
  entry: Pas5Entry,
  registryRow: RegistryRow | undefined,
  sharedTabs: ReadonlyMap<string, LibraryTab>,
) => TestExistingUpstreamResult = migrateLibrarySourcesSource;

const sourceFreeEntities: (
  base: Pas5Entities | undefined,
  updates: Pas5Entities,
) => TestSourceFreeResult = sourceFreeEntitiesSource;

const at = <T>(items: readonly T[], index: number): T => required(items[index], `item ${index}`);

const runRegistryCreate = (flags: string[] = [], withBase = false) => {
  const tabFlags = flags.includes("--tabs") ? [] : ["--tabs", "reading,paused,planning"];

  const result = spawnSync(
    "bun",
    [
      "-e",
      `
      import { BunServices } from '@effect/platform-bun';
      import { Effect } from 'effect';
      import { Command } from 'effect/cli';
      import { makeRootCommand } from './src/cli';
      import { buildEntitiesForEntry, pas5EntryFromRegistry } from './src/commands/pas5';
      import { buildPas5Zip, parsePas5 } from './src/pas5';
      import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      for (const key of Object.keys(process.env)) if (key.startsWith('MANIFOLD_')) delete process.env[key];
      process.env.MANIFOLD_TOKEN = 'test-token';
      const directory = mkdtempSync(join(tmpdir(), 'manifold-pas5-create-'));
      const row = (id, status, native = true) => ({
        id, provider:'anilist', providerId:id, title:id, createdAt:1000, updatedAt:2000,
        providers:[{provider:'anilist', externalId:id, updatedAt:1},
          ...(native ? [{provider:'mangadex',externalId:'md-'+id,updatedAt:1}] : [])],
        ...(status ? {state:{entryId:id,status,updatedAt:1}} : {}),
      });
      const rows = [row('excluded','dropped'), row('reading','reading'),
        row('rereading','re_reading'), row('paused','on_hold'), row('planning','plan_to_read'),
        row('stateless'), row('providerless','reading',false),
        {...row('deleted','reading'),tombstoned:true}];
      const canonical = row => ({id:row.id,provider:row.provider,providerId:row.providerId,
        title:'Hydrated '+row.id,aliases:['Alias '+row.id],
        metadata:{description:'Description '+row.id,coverUrl:'https://example.test/'+row.id+'.jpg'}});
      const requests = [];
      globalThis.fetch = async (request, init) => {
        const url = new URL(String(request));
        if (init.method !== 'GET') throw new Error('Unexpected write');
        if (url.pathname === '/v1/registry') return Response.json({entries:rows});
        const match = url.pathname.match(/^\\/v1\\/entries\\/([^/]+)\\/canonical$/);
        if (!match) throw new Error('Unexpected request '+url);
        requests.push(match[1]);
        return Response.json(canonical(rows.find(row => row.id === match[1])));
      };
      const baseFlags = [];
      if (${JSON.stringify(withBase)}) {
        const row = rows[0];
        const generated = buildEntitiesForEntry(pas5EntryFromRegistry(row,canonical(row)),row,new Map());
        const base = {__LIBRARY_MANGA_V5:{[generated.library.id]:generated.library},
          __SOURCE_MANGA_V5:Object.fromEntries(generated.sources.map(source => [source.id,source])),
          __MANGA_INFO_V5:generated.infos};
        row.providers.push({provider:'kagane',externalId:'kagane-excluded',updatedAt:2});
        const basePath = join(directory,'base.pas5');
        writeFileSync(basePath,buildPas5Zip(Object.fromEntries(Object.entries(base).map(([name,value]) => [name,JSON.stringify(value)]))));
        baseFlags.push('--base',basePath);
      }
      const out = join(directory,'out.pas5');
      try {
        await Effect.runPromise(Command.runWith(makeRootCommand('test'),{version:'test'})(
          ['pas5','create','--source','registry','--api-origin','https://example.test',
           '--apply','--out',out,...baseFlags,...${JSON.stringify([...tabFlags, ...flags])}]
        ).pipe(Effect.provide(BunServices.layer)));
        console.info('RESULT',JSON.stringify({requests,entities:await parsePas5(readFileSync(out))}));
      } finally { rmSync(directory,{recursive:true,force:true}); }
      `,
    ],
    { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", timeout: 20_000 },
  );

  expect(result.status, result.stderr).toBe(0);

  const payload = parseJsonObject(
    required(
      result.stdout.split("\n").find((line) => line.startsWith("RESULT ")),
      "RESULT line",
    ).slice(7),
  );

  const entities = objectAt(payload, "entities");

  return {
    requests: arrayAt(payload, "requests"),
    libraries: Object.values(objectAt(entities, "__LIBRARY_MANGA_V5")),
    sources: Object.values(objectAt(entities, "__SOURCE_MANGA_V5")),
    infos: Object.values(objectAt(entities, "__MANGA_INFO_V5")),
    output: result.stdout,
  };
};

describe("pas5 create output file", () => {
  it("refuses to write over the --base archive, before any request", () => {
    const result = spawnSync(
      "bun",
      [
        "-e",
        `
        import { BunServices } from '@effect/platform-bun';
        import { Effect } from 'effect';
        import { Command } from 'effect/cli';
        import { makeRootCommand } from './src/cli';
        for (const key of Object.keys(process.env)) if (key.startsWith('MANIFOLD_')) delete process.env[key];
        process.env.MANIFOLD_TOKEN = 'test-token';
        globalThis.fetch = async () => { throw new Error('Unexpected request'); };
        try {
          await Effect.runPromise(Command.runWith(makeRootCommand('test'),{version:'test'})(
            ['pas5','create','--source','registry','--api-origin','https://example.test',
             '--apply','--base','backups/device.pas5','--out','./backups/../backups/device.pas5']
          ).pipe(Effect.provide(BunServices.layer)));
        } catch (error) {
          console.error(error.message);
          process.exitCode = 1;
        }
        `,
      ],
      { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", timeout: 20_000 },
    );

    expect(result.stderr).toContain("--out must differ from --base");
    expect(result.status).toBe(1);
  });

  it("names the default file without colons", () => {
    expect(defaultPas5OutName(new Date("2026-11-12T19:55:01.234Z"))).toBe(
      "Paperback-Generated.2026-11-12.19-55-01.pas5",
    );
  });
});

describe("pas5 create registry scan", () => {
  it("hydrates only eligible new titles while preserving metadata and skip counts", () => {
    const result = runRegistryCreate();
    expect(result.requests).toEqual(["reading", "rereading", "paused", "planning"]);
    expect(result.libraries).toHaveLength(4);
    expect(result.infos).toContainEqual(
      expect.objectContaining({
        primaryTitle: "Hydrated paused",
        secondaryTitles: ["Alias paused"],
        synopsis: "Description paused",
        thumbnailUrl: "https://example.test/paused.jpg",
      }),
    );
    expect(result.output).toContain("7 active registry entries selected; 4 need live metadata.");
    expect(result.output).toContain("Skipped (status excluded by --tabs): 2");
    expect(result.output).toContain("Skipped (without content provider in registry): 1");
  });

  it("applies the registry limit before eligibility checks", () => {
    const result = runRegistryCreate(["--limit", "2"]);
    expect(result.requests).toEqual(["reading"]);
    expect(result.libraries).toHaveLength(1);
    expect(result.output).toContain("Skipped (status excluded by --tabs): 1");
  });

  it("keeps stateless and excluded-status titles with --tabs none", () => {
    const result = runRegistryCreate(["--tabs", "none"]);
    expect(result.requests).toEqual([
      "excluded",
      "reading",
      "rereading",
      "paused",
      "planning",
      "stateless",
    ]);
    expect(result.libraries).toHaveLength(6);
    expect(
      result.libraries.every(
        (row) => arrayAt(asObject(row, "library"), "libraryTabs").length === 0,
      ),
    ).toBe(true);
  });

  it("still enriches an existing base title outside the selected tabs", () => {
    const result = runRegistryCreate(["--limit", "1"], true);
    expect(result.requests).toEqual(["excluded"]);
    expect(result.libraries).toHaveLength(1);
    expect(result.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: "MangaDex", mangaId: "md-excluded" }),
        expect.objectContaining({ sourceId: "Kagane", mangaId: "kagane-excluded" }),
      ]),
    );
    expect(result.output).toContain("Existing library entries enriched: 1");
    expect(result.output).toContain("New library entries: 0");
  });
});

const entry: AniListRichEntry = {
  mediaId: 123,
  status: "CURRENT",
  title: "Example Manga",
  romajiTitle: "Example Manga Romaji",
  nativeTitle: "例",
  synonyms: [],
  mediaStatus: "RELEASING",
};

const registryRow: RegistryRow = {
  id: "canonical-id",
  provider: "anilist",
  providerId: "123",
  title: entry.title,
  createdAt: 1,
  updatedAt: 1,
  providers: [
    { provider: "anilist", externalId: "123", updatedAt: 1 },
    { provider: "mangadex", externalId: "mangadex-id", updatedAt: 1 },
  ],
};

const multiProviderRow: RegistryRow = {
  ...registryRow,
  providers: [
    ...registryRow.providers,
    { provider: "kagane", externalId: "019c3a01-3106-7c50-b441-987e27995a11", updatedAt: 1 },
    { provider: "manganato", externalId: "villains-are-destined-to-die", updatedAt: 1 },
    { provider: "xcomic", externalId: "5ovmw", updatedAt: 1 },
  ],
};

const buildEntry = (
  entry: AniListRichEntry,
  registryRow: RegistryRow | undefined,
): TestGeneratedEntry =>
  buildEntitiesForEntry(pas5EntryFromAniList(entry, registryRow), registryRow, new Map());

const migrate = (
  base: Pas5Entities,
  libraryId: string,
  entry: AniListRichEntry,
  registryRow: RegistryRow | undefined,
  sharedTabs: ReadonlyMap<string, LibraryTab> = new Map(),
): TestExistingUpstreamResult =>
  migrateLibrarySources(
    base,
    libraryId,
    pas5EntryFromAniList(entry, registryRow),
    registryRow,
    sharedTabs,
  );

const sourceFree = (base: Pas5Entities | undefined, updates: Pas5Entities): TestSourceFreeResult =>
  sourceFreeEntities(base, updates);

const entitiesFrom = (generated: TestGeneratedEntry): Pas5Entities => ({
  __LIBRARY_MANGA_V5: { [generated.library.id]: generated.library },
  __SOURCE_MANGA_V5: Object.fromEntries(generated.sources.map((source) => [source.id, source])),
  __MANGA_INFO_V5: generated.infos,
});

const legacyEntry = (): TestGeneratedEntry => {
  const generated = buildEntry(entry, registryRow);

  const comix = {
    ...at(generated.sources, 0),
    id: "legacy-comix",
    sourceId: "Comix",
    mangaId: "comix-id",
    mangaInfo: { id: "Comix:comix-id", type: "__MANGA_INFO_V5" as const },
  };

  return {
    library: {
      ...generated.library,
      attachedSources: [
        ...generated.library.attachedSources,
        { id: comix.id, type: "__SOURCE_MANGA_V5" },
      ],
    },
    sources: [at(generated.sources, 0), comix, at(generated.sources, 1)],
    infos: { ...generated.infos, [comix.mangaInfo.id]: at(Object.values(generated.infos), 0) },
  };
};

describe("al2pas5 source attachments", () => {
  it.each([false, true])(
    "strips retired base attachments and dependent records (enrich=%s)",
    async (enrich) => {
      const generated = legacyEntry();
      const base = entitiesFrom(generated);
      const mangadex = at(generated.sources, 0);
      const comix = at(generated.sources, 1);
      const tracker = at(generated.sources, 2);

      for (const [id, sources] of [
        ["COMIX-ONLY", [comix]],
        ["TRACKER-ONLY", [comix, tracker]],
        ["OTHER-SOURCE", [comix, { ...mangadex, id: "other", sourceId: "OtherSource" }]],
      ] as const) {
        base.__LIBRARY_MANGA_V5[id] = {
          ...generated.library,
          id,
          attachedSources: sources.map((source) => ({ id: source.id, type: "__SOURCE_MANGA_V5" })),
        };

        for (const source of sources) {
          base.__SOURCE_MANGA_V5[source.id] = source;
        }
      }

      const archive = {
        ...base,
        "__CHAPTER_V5-1": { retired: { id: "retired", sourceManga: { id: comix.id } } },
        "__CHAPTER_V5-2": { kept: { id: "kept", sourceManga: { id: mangadex.id } } },
        "__CHAPTER_PROGRESS_MARKER_V5-1": { retired: { chapter: { id: "retired" } } },
        "__CHAPTER_PROGRESS_MARKER_V5-2": { kept: { chapter: { id: "kept" } } },
        __OTHER_ENTITY: { untouched: true },
      };

      const migrated = enrich ? migrate(base, generated.library.id, entry, registryRow) : undefined;

      const cleaned = sourceFree(archive, {
        __LIBRARY_MANGA_V5: migrated ? { [generated.library.id]: migrated.library } : {},
        __SOURCE_MANGA_V5: Object.fromEntries(
          (migrated?.sources ?? []).map((source) => [source.id, source]),
        ),
        __MANGA_INFO_V5: migrated?.infos ?? {},
      }).entities;

      const result = await parsePas5(
        buildPas5Zip(
          Object.fromEntries(
            Object.entries(cleaned).map(([name, records]) => [name, JSON.stringify(records)]),
          ),
        ),
      );

      expect(
        Object.values(result.__SOURCE_MANGA_V5)
          .map((source) => source.sourceId)
          .sort(),
      ).toEqual(["MANIFOLD", "MangaDex", "OtherSource"]);
      expect(result.__MANGA_INFO_V5).not.toHaveProperty(comix.mangaInfo.id);
      expect(result.__LIBRARY_MANGA_V5).not.toHaveProperty("COMIX-ONLY");
      expect(
        required(result.__LIBRARY_MANGA_V5["TRACKER-ONLY"], "TRACKER-ONLY library").attachedSources,
      ).toEqual([{ id: tracker.id, type: "__SOURCE_MANGA_V5" }]);
      expect(
        required(result.__LIBRARY_MANGA_V5["OTHER-SOURCE"], "OTHER-SOURCE library").attachedSources,
      ).toEqual([{ id: "other", type: "__SOURCE_MANGA_V5" }]);
      expect(result).toMatchObject({
        "__CHAPTER_V5-2": archive["__CHAPTER_V5-2"],
        "__CHAPTER_PROGRESS_MARKER_V5-2": archive["__CHAPTER_PROGRESS_MARKER_V5-2"],
        __OTHER_ENTITY: archive.__OTHER_ENTITY,
      });
      expect(
        Object.entries(result).filter(([name]) =>
          ["__CHAPTER_V5-1", "__CHAPTER_PROGRESS_MARKER_V5-1"].includes(name),
        ),
      ).toEqual([
        ["__CHAPTER_V5-1", {}],
        ["__CHAPTER_PROGRESS_MARKER_V5-1", {}],
      ]);
    },
  );

  it.each([
    ["MangaDex", ["Comix", "MANIFOLD"]],
    ["Comix", ["MangaDex", "MANIFOLD"]],
    ["MANIFOLD", ["MangaDex", "Comix"]],
  ] as const)(
    "isolates %s without changing entry identity or metadata",
    async (retained, excluded) => {
      const original = entitiesFrom(legacyEntry());

      const source = required(
        Object.values(original.__SOURCE_MANGA_V5).find((s) => s.sourceId === retained),
        `${retained} source`,
      );

      const result = filterPas5Providers(original, new Set(excluded));
      expect(result.__SOURCE_MANGA_V5).toEqual({ [source.id]: source });
      expect(result.__MANGA_INFO_V5).toEqual({
        [source.mangaInfo.id]: original.__MANGA_INFO_V5[source.mangaInfo.id],
      });
      const library = at(Object.values(original.__LIBRARY_MANGA_V5), 0);
      expect(result.__LIBRARY_MANGA_V5).toEqual({
        [library.id]: {
          ...library,
          attachedSources: [{ id: source.id, type: "__SOURCE_MANGA_V5" }],
        },
      });
      expect(
        await parsePas5(
          buildPas5Zip(
            Object.fromEntries(
              Object.entries(result).map(([name, records]) => [name, JSON.stringify(records)]),
            ),
          ),
        ),
      ).toEqual(result);
      expect(Object.values(original.__SOURCE_MANGA_V5)).toHaveLength(3);
    },
  );

  it("drops entries missing the remaining provider and retains shared metadata", () => {
    const generated = legacyEntry();
    const original = entitiesFrom(generated);
    const mangadex = at(generated.sources, 0);
    const comix = at(generated.sources, 1);
    const tracker = at(generated.sources, 2);
    original.__SOURCE_MANGA_V5[comix.id] = { ...comix, mangaInfo: mangadex.mangaInfo };
    original.__LIBRARY_MANGA_V5["tracker-only"] = {
      ...generated.library,
      id: "tracker-only",
      attachedSources: [{ id: tracker.id, type: "__SOURCE_MANGA_V5" }],
    };
    const filtered = filterPas5Providers(original, new Set(["MANIFOLD", "MangaDex"]));
    expect(Object.keys(filtered.__LIBRARY_MANGA_V5)).toEqual([generated.library.id]);
    expect(Object.keys(filtered.__MANGA_INFO_V5)).toEqual([mangadex.mangaInfo.id]);
    expect(filtered.__SOURCE_MANGA_V5).toEqual({
      [comix.id]: { ...comix, mangaInfo: mangadex.mangaInfo },
    });
  });

  it("removes excluded chapters and their markers across chunks, preserving unrelated data", () => {
    const original = entitiesFrom(legacyEntry());
    const sources = Object.values(original.__SOURCE_MANGA_V5);
    const mangadex = at(sources, 0);
    const comix = at(sources, 1);
    const keptChapter = { id: "kept", sourceManga: { id: comix.id, type: "__SOURCE_MANGA_V5" } };
    const keptMarker = { id: "marker-kept", chapter: { id: "kept", type: "__CHAPTER_V5" } };

    const archive = {
      ...original,
      __CHAPTER_PROGRESS_MARKER_V5: { dropped: { chapter: { id: "chapter-id" } } },
      "__CHAPTER_PROGRESS_MARKER_V5-2": { keptMarker },
      "__CHAPTER_V5-1": {
        "chapter-key": { id: "chapter-id", sourceManga: { id: mangadex.id } },
      },
      "__CHAPTER_V5-2": { kept: keptChapter },
      __OTHER_ENTITY: { untouched: { value: 123 } },
    };

    expect(filterPas5Providers(archive, new Set(["MangaDex"]))).toMatchObject({
      __CHAPTER_PROGRESS_MARKER_V5: {},
      "__CHAPTER_PROGRESS_MARKER_V5-2": { keptMarker },
      "__CHAPTER_V5-1": {},
      "__CHAPTER_V5-2": { kept: keptChapter },
      __OTHER_ENTITY: archive.__OTHER_ENTITY,
    });
    const filtered = filterPas5Providers(archive, new Set(["MangaDex"]));
    expect(Object.keys(filtered.__SOURCE_MANGA_V5)).toHaveLength(2);
    // Empty expectations in toMatchObject alone would not detect leftover records.
    expect(
      Object.fromEntries(
        Object.entries(filtered).filter(
          ([name]) => name === "__CHAPTER_PROGRESS_MARKER_V5" || name === "__CHAPTER_V5-1",
        ),
      ),
    ).toEqual({ __CHAPTER_PROGRESS_MARKER_V5: {}, "__CHAPTER_V5-1": {} });
  });

  it("uses the uppercase library UUID representation found in device exports", () => {
    const generated = buildEntry(entry, registryRow);
    expect(generated.library.id).toMatch(
      /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/,
    );
  });

  it("uses uppercase source UUIDs and preserves actual provider IDs", () => {
    const generated = buildEntry(entry, registryRow);
    const uppercaseUuid = /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/;

    for (const source of generated.sources) {
      expect(source.id).toMatch(uppercaseUuid);
    }

    // Attached references point at the same (uppercase) source ids.
    expect(generated.library.attachedSources.map((reference) => reference.id)).toEqual(
      generated.sources.map((source) => source.id),
    );
    // Provider identities are untouched: real registry UUID and provider IDs.
    expect(generated.sources.map(({ sourceId, mangaId }) => ({ sourceId, mangaId }))).toEqual([
      { sourceId: "MangaDex", mangaId: "mangadex-id" },
      { sourceId: "MANIFOLD", mangaId: "canonical-id" },
    ]);
  });

  it("repairs lowercase base library keys and IDs without changing source identities", async () => {
    const generated = buildEntry(entry, registryRow);
    const lowercaseId = "8f856402-f384-4dc5-89da-25089bb9e15f";
    const uppercaseId = "8F856402-F384-4DC5-89DA-25089BB9E15F";
    const library = { ...generated.library, id: lowercaseId };

    const base = {
      ...entitiesFrom(generated),
      __LIBRARY_MANGA_V5: { [lowercaseId]: library },
    };

    const empty = {
      __LIBRARY_MANGA_V5: {},
      __SOURCE_MANGA_V5: {},
      __MANGA_INFO_V5: {},
    };

    const repaired = sourceFree(base, empty).entities;

    const roundTrip = await parsePas5(
      buildPas5Zip(
        Object.fromEntries(
          Object.entries(repaired).map(([name, records]) => [name, JSON.stringify(records)]),
        ),
      ),
    );

    expect(roundTrip.__LIBRARY_MANGA_V5).toEqual({
      [uppercaseId]: { ...library, id: uppercaseId },
    });
    expect(roundTrip.__SOURCE_MANGA_V5).toEqual(base.__SOURCE_MANGA_V5);
    expect(roundTrip.__MANGA_INFO_V5).toEqual(base.__MANGA_INFO_V5);
    expect(sourceFree(roundTrip, empty).entities).toEqual(roundTrip);
  });

  it("adds every proven upstream provider to new library entries", async () => {
    const generated = buildEntry(entry, multiProviderRow);

    expect(generated.sources.map(({ sourceId, mangaId }) => ({ sourceId, mangaId }))).toEqual([
      { sourceId: "MangaDex", mangaId: "mangadex-id" },
      { sourceId: "Kagane", mangaId: "019c3a01-3106-7c50-b441-987e27995a11" },
      { sourceId: "MangaNato", mangaId: "villains-are-destined-to-die" },
      { sourceId: "XCOMIC", mangaId: "5ovmw" },
      { sourceId: "MANIFOLD", mangaId: "canonical-id" },
    ]);
    expect(generated.library.attachedSources.map((source) => source.id)).toEqual(
      generated.sources.map((source) => source.id),
    );
    expect(Object.keys(generated.infos)).toHaveLength(5);

    for (const source of generated.sources) {
      expect(generated.infos[source.mangaInfo.id]?.primaryTitle).toBe(entry.title);
    }

    const entities = entitiesFrom(generated);
    expect(
      await parsePas5(
        buildPas5Zip(
          Object.fromEntries(
            Object.entries(entities).map(([name, records]) => [name, JSON.stringify(records)]),
          ),
        ),
      ),
    ).toEqual(entities);
  });

  it.each([
    [undefined, "https://manifold.jfa.dev/android-chrome-512x512.png"],
    ["", "https://manifold.jfa.dev/android-chrome-512x512.png"],
    ["  ", "https://manifold.jfa.dev/android-chrome-512x512.png"],
    ["cover.jpg", "https://manifold.jfa.dev/android-chrome-512x512.png"],
    ["https://", "https://manifold.jfa.dev/android-chrome-512x512.png"],
    ["data:image/png;base64,AAAA", "https://manifold.jfa.dev/android-chrome-512x512.png"],
    ["https://example.test/cover.jpg?size=large", "https://example.test/cover.jpg?size=large"],
    [" http://example.test/cover.jpg ", "http://example.test/cover.jpg"],
  ])("writes decodable thumbnails for cover %j", async (coverUrl, expected) => {
    const generated = entitiesFrom(buildEntry({ ...entry, coverUrl }, multiProviderRow));

    const archive = await parsePas5(
      buildPas5Zip(
        Object.fromEntries(
          Object.entries(generated).map(([name, records]) => [name, JSON.stringify(records)]),
        ),
      ),
    );

    expect(Object.values(archive.__MANGA_INFO_V5).map((info) => info.thumbnailUrl)).toEqual([
      expected,
      expected,
      expected,
      expected,
      expected,
    ]);
  });

  it("repairs empty base thumbnails without changing valid covers or other metadata", () => {
    const base = entitiesFrom(
      buildEntry({ ...entry, coverUrl: "https://example.test/cover.jpg" }, registryRow),
    );

    const infoId = at(Object.keys(base.__MANGA_INFO_V5), 0);
    base.__MANGA_INFO_V5[infoId] = {
      ...required(base.__MANGA_INFO_V5[infoId], "manga info"),
      thumbnailUrl: "",
    };

    const result = sourceFree(base, {
      __LIBRARY_MANGA_V5: {},
      __SOURCE_MANGA_V5: {},
      __MANGA_INFO_V5: {},
    }).entities;

    expect(result).toEqual({
      ...base,
      __MANGA_INFO_V5: {
        ...base.__MANGA_INFO_V5,
        [infoId]: {
          ...base.__MANGA_INFO_V5[infoId],
          thumbnailUrl: "https://manifold.jfa.dev/android-chrome-512x512.png",
        },
      },
    });
    expect(base.__MANGA_INFO_V5[infoId]?.thumbnailUrl).toBe("");
  });

  it("generates from registry identity and list state without AniList metadata", () => {
    const row: RegistryRow = {
      ...registryRow,
      provider: "mal",
      providerId: "456",
      state: {
        entryId: "canonical-id",
        status: "reading",
        updatedAt: 2,
      },
    };

    const entry = pas5EntryFromRegistry(row, {
      id: row.id,
      provider: "mal",
      providerId: "456",
      title: "Registry Title",
      aliases: ["Registry Alias"],
      metadata: {
        description: "A registry-backed description.",
        coverUrl: "https://example.test/cover.jpg",
        status: "finished",
      },
    });

    const generated = buildEntitiesForEntry(
      entry,
      row,
      new Map([["Reading", { id: "reading", name: "Reading", sortOrder: 0 }]]),
    );

    expect(generated.library.libraryTabs).toEqual([
      { id: "reading", name: "Reading", sortOrder: 0 },
    ]);
    expect(generated.sources.map(({ sourceId, mangaId }) => ({ sourceId, mangaId }))).toEqual([
      { sourceId: "MangaDex", mangaId: "mangadex-id" },
      { sourceId: "MANIFOLD", mangaId: "canonical-id" },
    ]);

    const tracker =
      generated.infos[
        required(
          generated.sources.find((source) => source.sourceId === "MANIFOLD"),
          "MANIFOLD source",
        ).mangaInfo.id
      ];

    expect(tracker).toMatchObject({
      primaryTitle: "Registry Title",
      synopsis: "A registry-backed description.",
      thumbnailUrl: "https://example.test/cover.jpg",
      status: "FINISHED",
      secondaryTitles: ["Registry Alias"],
      additionalInfo: {
        "Canonical ID": "canonical-id",
        "Canonical provider": "mal",
        "Canonical provider ID": "456",
      },
    });
  });

  it("enriches an existing entry without duplicating its library row", () => {
    const originalRow: RegistryRow = {
      ...registryRow,
      providers: registryRow.providers.filter((provider) => provider.provider === "anilist"),
    };

    const original = entitiesFrom(buildEntry(entry, originalRow));

    const matches = matchingBaseLibraryIds(
      original,
      pas5EntryFromAniList(entry, registryRow),
      registryRow,
    );

    expect(matches).toEqual([Object.keys(original.__LIBRARY_MANGA_V5)[0]]);
    const result = migrate(original, at(matches, 0), entry, multiProviderRow);
    expect(result.sources.map(({ sourceId, mangaId }) => ({ sourceId, mangaId }))).toEqual([
      { sourceId: "MangaDex", mangaId: "mangadex-id" },
      { sourceId: "Kagane", mangaId: "019c3a01-3106-7c50-b441-987e27995a11" },
      { sourceId: "MangaNato", mangaId: "villains-are-destined-to-die" },
      { sourceId: "XCOMIC", mangaId: "5ovmw" },
    ]);
    expect(result.library.attachedSources).toHaveLength(5);
    expect(result.conflicts).toBe(0);

    const enriched: Pas5Entities = {
      __LIBRARY_MANGA_V5: { [at(matches, 0)]: result.library },
      __SOURCE_MANGA_V5: {
        ...original.__SOURCE_MANGA_V5,
        ...Object.fromEntries(result.sources.map((source) => [source.id, source])),
      },
      __MANGA_INFO_V5: {
        ...original.__MANGA_INFO_V5,
        ...result.infos,
      },
    };

    expect(migrate(enriched, at(matches, 0), entry, multiProviderRow).sources).toHaveLength(0);
  });

  it("replaces a stale tracker UUID and prunes its orphaned metadata", () => {
    const generated = buildEntry(entry, {
      ...registryRow,
      id: "91a074d5-6c22-42cc-9846-3d55a32bfa83",
    });

    const base = entitiesFrom(generated);
    expect(
      matchingBaseLibraryIds(base, pas5EntryFromAniList(entry, registryRow), registryRow),
    ).toEqual([generated.library.id]);
    const result = migrate(base, generated.library.id, entry, registryRow);
    expect(result.conflicts).toBe(0);
    expect(result.sources).toEqual([
      expect.objectContaining({ sourceId: "MANIFOLD", mangaId: registryRow.id }),
    ]);

    const cleaned: Pas5Entities = sourceFree(base, {
      __LIBRARY_MANGA_V5: { [generated.library.id]: result.library },
      __SOURCE_MANGA_V5: Object.fromEntries(result.sources.map((source) => [source.id, source])),
      __MANGA_INFO_V5: result.infos,
    }).entities;

    expect(Object.values(cleaned.__SOURCE_MANGA_V5)).toHaveLength(2);
    expect(
      Object.values(cleaned.__SOURCE_MANGA_V5)
        .filter((source) => source.sourceId === "MANIFOLD")
        .map((source) => source.mangaId),
    ).toEqual([registryRow.id]);
    expect(
      Object.values(cleaned.__MANGA_INFO_V5)
        .filter((info) => info.additionalInfo?.["Canonical ID"])
        .map((info) => info.additionalInfo?.["Canonical ID"]),
    ).toEqual([registryRow.id]);
    expect(migrate(cleaned, generated.library.id, entry, registryRow).sources).toHaveLength(0);
  });

  it("fills missing tabs without new sources and preserves existing collections", () => {
    const generated = buildEntry(entry, registryRow);
    const base = entitiesFrom(generated);
    const tab = { id: "shared-reading", name: "Reading", sortOrder: 0 };
    const tabs = new Map([[tab.name, tab]]);
    const result = migrate(base, generated.library.id, entry, registryRow, tabs);
    expect(result.sources).toHaveLength(0);
    expect(result.library.libraryTabs).toEqual([tab]);
    expect(migrate(base, generated.library.id, entry, registryRow).library.libraryTabs).toEqual([]);
    const custom = { id: "custom", name: "Favorites", sortOrder: 5 };
    base.__LIBRARY_MANGA_V5[generated.library.id] = { ...generated.library, libraryTabs: [custom] };
    expect(
      migrate(base, generated.library.id, entry, registryRow, tabs).library.libraryTabs,
    ).toEqual([custom]);
  });

  it("does not invent a tracker binding without a current registry row", () => {
    const generated = buildEntry(entry, registryRow);
    const base = entitiesFrom(generated);
    base.__LIBRARY_MANGA_V5[generated.library.id] = {
      ...generated.library,
      attachedSources: generated.library.attachedSources.slice(0, 2),
    };
    const result = migrate(base, generated.library.id, entry, undefined);
    expect(result.sources).toEqual([]);
    expect(result.library.attachedSources).toHaveLength(2);
  });

  it.each(["MangaDex", "Kagane", "MangaNato", "XCOMIC"])(
    "does not replace a conflicting %s attachment",
    (sourceId) => {
      const generated = buildEntry(entry, multiProviderRow);
      const base = entitiesFrom(generated);

      const source = required(
        generated.sources.find((source) => source.sourceId === sourceId),
        `${sourceId} source`,
      );

      base.__SOURCE_MANGA_V5[source.id] = {
        ...source,
        mangaId: "different-provider-id",
      };

      const result = migrate(base, generated.library.id, entry, multiProviderRow);
      expect(result.sources).toHaveLength(0);
      expect(result.conflicts).toBe(1);
      expect(result.library.attachedSources).toEqual(generated.library.attachedSources);
    },
  );

  it("removes ManifoldSource and preserves tracker-only libraries", () => {
    const generated = buildEntry(entry, registryRow);
    const base = entitiesFrom(generated);
    const legacyInfoId = "ManifoldSource:canonical-id";

    const legacySource = {
      ...at(generated.sources, 0),
      id: "legacy-source",
      sourceId: "ManifoldSource",
      mangaId: registryRow.id,
      mangaInfo: { id: legacyInfoId, type: "__MANGA_INFO_V5" as const },
    };

    base.__SOURCE_MANGA_V5[legacySource.id] = legacySource;
    base.__MANGA_INFO_V5[legacyInfoId] = required(
      generated.infos[at(generated.sources, 0).mangaInfo.id],
      "first source info",
    );
    base.__LIBRARY_MANGA_V5[generated.library.id] = {
      ...generated.library,
      attachedSources: [
        { id: legacySource.id, type: "__SOURCE_MANGA_V5" },
        ...generated.library.attachedSources,
      ],
    };

    const cleaned = sourceFree(base, {
      __LIBRARY_MANGA_V5: {},
      __SOURCE_MANGA_V5: {},
      __MANGA_INFO_V5: {},
    });

    expect(cleaned.removedLegacySources).toBe(1);
    expect(cleaned.removedProviderlessLibraries).toBe(0);
    expect(Object.values(cleaned.entities.__SOURCE_MANGA_V5)).not.toContainEqual(
      expect.objectContaining({ sourceId: "ManifoldSource" }),
    );

    const trackerOnly = entitiesFrom(
      buildEntry(entry, {
        ...registryRow,
        providers: registryRow.providers.filter((provider) => provider.provider === "anilist"),
      }),
    );

    const pruned = sourceFree(undefined, trackerOnly);
    expect(pruned.removedProviderlessLibraries).toBe(0);
    expect(pruned.entities).toEqual(trackerOnly);
  });

  it("requires a proven native content provider", () => {
    expect(hasUpstreamProvider(registryRow)).toBe(true);
    expect(
      hasUpstreamProvider({
        ...registryRow,
        providers: registryRow.providers.filter((provider) => provider.provider === "anilist"),
      }),
    ).toBe(false);
    expect(hasUpstreamProvider(undefined)).toBe(false);
  });

  it.each([
    ["kagane", "Kagane", "019c3a01-3106-7c50-b441-987e27995a11"],
    ["manganato", "MangaNato", "villains-are-destined-to-die"],
    ["xcomic", "XCOMIC", "5ovmw"],
  ] as const)(
    "generates and finds %s-only entries without MangaDex or tracker evidence",
    (provider, sourceId, externalId) => {
      const row = { ...registryRow, providers: [{ provider, externalId, updatedAt: 1 }] };
      expect(hasUpstreamProvider(row)).toBe(true);
      const generated = buildEntry(entry, row);
      expect(generated.sources.map(({ sourceId, mangaId }) => ({ sourceId, mangaId }))).toEqual([
        { sourceId, mangaId: externalId },
        { sourceId: "MANIFOLD", mangaId: row.id },
      ]);
      const native = at(generated.sources, 0);

      const base = entitiesFrom({
        ...generated,
        library: {
          ...generated.library,
          attachedSources: [{ id: native.id, type: "__SOURCE_MANGA_V5" }],
        },
        sources: [native],
        infos: {
          [native.mangaInfo.id]: required(generated.infos[native.mangaInfo.id], "native info"),
        },
      });

      const matches = matchingBaseLibraryIds(base, pas5EntryFromAniList(entry, row), row);
      expect(matches).toEqual([generated.library.id]);
      const enriched = migrate(base, at(matches, 0), entry, row);
      expect(enriched.sources.map(({ sourceId }) => sourceId)).toEqual(["MANIFOLD"]);
      expect(enriched.conflicts).toBe(0);
    },
  );

  it("does not match unrelated base metadata when the registry is unresolved", () => {
    const generated = buildEntry(entry, registryRow);
    const base = entitiesFrom(generated);

    const unrelated: AniListRichEntry = {
      ...entry,
      mediaId: 999,
      title: "Unrelated Manga",
    };

    expect(
      matchingBaseLibraryIds(base, pas5EntryFromAniList(unrelated, undefined), undefined),
    ).toEqual([]);
  });
});

describe("readZipText", () => {
  const archive = (): Buffer => buildPas5Zip({ "a.json": '{"a":1}', "b.json": '{"b":2}' });

  /** Offset of the first central directory record (signature PK\x01\x02). */
  const centralStart = (buf: Buffer): number => buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));

  it("reads back what buildZip wrote", () => {
    expect(readZipText(archive())).toEqual({ "a.json": '{"a":1}', "b.json": '{"b":2}' });
  });

  it("names the entry whose local header offset is outside the file", () => {
    const buf = archive();
    buf.writeUInt32LE(0xff_ff_ff_f0, centralStart(buf) + 42);

    expect(() => readZipText(buf)).toThrow("Corrupt zip archive: the header of a.json");
  });

  it("refuses an entry whose data would run past the end of the file", () => {
    const buf = archive();
    buf.writeUInt32LE(buf.length, centralStart(buf) + 20);

    expect(() => readZipText(buf)).toThrow("Corrupt zip archive: the data of a.json");
  });

  it("refuses a local offset that does not point at a local header", () => {
    const buf = archive();
    buf.writeUInt32LE(3, centralStart(buf) + 42);

    expect(() => readZipText(buf)).toThrow("Corrupt zip archive: no local header for a.json");
  });
});

describe("parsePas5 validation", () => {
  const zip = (files: JsonObject): Buffer =>
    buildPas5Zip(
      Object.fromEntries(
        Object.entries(files).map(([name, value]) => [name, JSON.stringify(value)]),
      ),
    );

  const nativeArchive = {
    __LIBRARY_MANGA_V5: {
      "NATIVE-LIB": {
        id: "NATIVE-LIB",
        schemaVersion: 1,
        attachedSources: [{ id: "NATIVE-SRC", type: "__SOURCE_MANGA_V5" }],
        libraryTabs: [{ id: "TAB", name: "Reading", sortOrder: 0 }],
        lastUpdated: 800_000_000.5,
        dateBookmarked: 799_000_000,
        lastRead: -63_114_076_800,
        deviceOnlyField: { nested: [1, 2] },
      },
    },
    __SOURCE_MANGA_V5: {
      "NATIVE-SRC": {
        id: "NATIVE-SRC",
        sourceId: "MangaDex",
        mangaId: "native-md-id",
        schemaVersion: 1,
        mangaInfo: { id: "-7833653858300381379", type: "__MANGA_INFO_V5" },
        lastSync: 12,
      },
    },
    __MANGA_INFO_V5: {
      "-7833653858300381379": {
        primaryTitle: "Native Title",
        secondaryTitles: ["Alt"],
        author: "Author",
        shareUrl: "https://example.test/native",
        additionalInfo: { "Canonical ID": "canonical-id", views: 7 },
        tagGroups: [{ id: "genres", tags: [{ id: "action", title: "Action" }] }],
      },
    },
    "__CHAPTER_V5-1": { c1: { id: "c1", sourceManga: { id: "NATIVE-SRC" }, chapNum: 1 } },
    "__CHAPTER_PROGRESS_MARKER_V5-1": { m1: { chapter: { id: "c1" }, completed: true } },
    __UNKNOWN_FUTURE_V5: { anything: { kept: true } },
  };

  it("keeps int64 manga-info ids, unknown fields and unknown entity files across round trips", async () => {
    const parsed = await parsePas5(zip(nativeArchive));
    expect(parsed).toEqual(nativeArchive);

    const filtered = filterPas5Providers(parsed, new Set());
    expect(await parsePas5(buildPas5Zip(pas5ArchiveFiles(filtered)))).toEqual(nativeArchive);

    expect(
      matchingBaseLibraryIds(parsed, pas5EntryFromAniList(entry, registryRow), registryRow),
    ).toEqual(["NATIVE-LIB"]);
  });

  it("tolerates malformed records nothing references and writes them back unchanged", async () => {
    const archive = {
      ...nativeArchive,
      __SOURCE_MANGA_V5: {
        ...nativeArchive.__SOURCE_MANGA_V5,
        cached: null,
        orphan: {
          id: "orphan",
          sourceId: "Kagane",
          mangaInfo: { id: "77", type: "__MANGA_INFO_V5" },
        },
        excluded: { sourceId: "Comix" },
      },
      __MANGA_INFO_V5: { ...nativeArchive.__MANGA_INFO_V5, "77": { primaryTitle: 7 }, stale: 1 },
      "__CHAPTER_V5-1": {
        ...nativeArchive["__CHAPTER_V5-1"],
        c2: { id: "c2", sourceManga: { id: "orphan" } },
      },
    };

    const parsed = await parsePas5(zip(archive));
    expect(parsed.__SOURCE_MANGA_V5).toEqual(nativeArchive.__SOURCE_MANGA_V5);
    expect(parsed.__MANGA_INFO_V5).toEqual(nativeArchive.__MANGA_INFO_V5);
    expect(parsed.unvalidated).toEqual({
      __SOURCE_MANGA_V5: {
        cached: null,
        orphan: archive.__SOURCE_MANGA_V5.orphan,
        excluded: archive.__SOURCE_MANGA_V5.excluded,
      },
      __MANGA_INFO_V5: { "77": { primaryTitle: 7 }, stale: 1 },
    });

    expect(await parsePas5(buildPas5Zip(pas5ArchiveFiles(parsed)))).toEqual(parsed);

    // Filtering keeps leftovers (and their chapters) except excluded providers and orphaned infos.
    const filtered = await parsePas5(
      buildPas5Zip(pas5ArchiveFiles(filterPas5Providers(parsed, new Set(["Comix"])))),
    );

    expect(filtered.unvalidated).toEqual({
      __SOURCE_MANGA_V5: { cached: null, orphan: archive.__SOURCE_MANGA_V5.orphan },
      __MANGA_INFO_V5: { "77": { primaryTitle: 7 } },
    });
    expect(filtered).toMatchObject({ "__CHAPTER_V5-1": archive["__CHAPTER_V5-1"] });

    // --base output keeps only library-referenced records, as before.
    expect(
      sourceFree(parsed, { __LIBRARY_MANGA_V5: {}, __SOURCE_MANGA_V5: {}, __MANGA_INFO_V5: {} })
        .entities.unvalidated,
    ).toBeUndefined();
  });

  it("defaults absent library, source and manga-info files to empty maps", async () => {
    const chapters = { "__CHAPTER_V5-1": nativeArchive["__CHAPTER_V5-1"] };
    expect(await parsePas5(zip(chapters))).toEqual({
      ...chapters,
      __LIBRARY_MANGA_V5: {},
      __SOURCE_MANGA_V5: {},
      __MANGA_INFO_V5: {},
    });
  });

  it.each([
    [
      "a library without attachedSources",
      {
        ...nativeArchive,
        __LIBRARY_MANGA_V5: { BROKEN: { id: "BROKEN", libraryTabs: [] } },
      },
      /Malformed PAS5 __LIBRARY_MANGA_V5 record "BROKEN": expected id, attachedSources/,
    ],
    [
      "a source whose manga-info reference has no type",
      {
        ...nativeArchive,
        __SOURCE_MANGA_V5: {
          "NATIVE-SRC": {
            ...nativeArchive.__SOURCE_MANGA_V5["NATIVE-SRC"],
            mangaInfo: { id: "-7833653858300381379" },
          },
        },
      },
      /Malformed PAS5 __SOURCE_MANGA_V5 record "NATIVE-SRC"/,
    ],
    [
      // Real ids exceed 2^53, so a JSON number would already be rounded to the wrong key.
      "a numeric manga-info id",
      {
        ...nativeArchive,
        __SOURCE_MANGA_V5: {
          "NATIVE-SRC": {
            ...nativeArchive.__SOURCE_MANGA_V5["NATIVE-SRC"],
            mangaInfo: { id: 4242, type: "__MANGA_INFO_V5" },
          },
        },
      },
      /Malformed PAS5 __SOURCE_MANGA_V5 record "NATIVE-SRC"/,
    ],
    [
      "manga info referenced by a valid source",
      { ...nativeArchive, __MANGA_INFO_V5: { "-7833653858300381379": { primaryTitle: 42 } } },
      /Malformed PAS5 __MANGA_INFO_V5 record "-7833653858300381379"/,
    ],
    [
      "a non-object entity file",
      { ...nativeArchive, __MANGA_INFO_V5: [] },
      /PAS5 entity file __MANGA_INFO_V5 must be a JSON object/,
    ],
  ])("rejects %s with a named error", async (_, archive, message) => {
    await expect(parsePas5(zip(archive))).rejects.toThrow(message);
  });
});
