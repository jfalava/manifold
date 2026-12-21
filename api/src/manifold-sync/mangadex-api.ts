import { readEntry } from "./sql-helpers";
import { getAuthAccessToken } from "./auth";
import type { SyncHost } from "./host";
import { MD_LIBRARY_TTL_MS, MD_REQUEST_CONCURRENCY, now } from "./constants";
import { Effect, Fiber, Option, Result, Schema } from "effect";
import { fromPromise } from "./from-promise";
import { manifoldUserAgent } from "@manifold/json";
import { createMangaDexClient, MangaDexReadingStatus } from "@manifold/mangadex";
import type {
  MangaDexChapter,
  MangaDexClient,
  MangaDexPaged,
  MangaDexRating,
} from "@manifold/mangadex";
import type {
  RegistryEntry,
  SetMangaDexStatusInput,
  MangaDexLibraryItem,
  MangaDexLibrarySummary,
  MangaDexTitleRefresh,
} from "../domain";
import {
  composeMangaDexEntryStat,
  MD_STATS_FEED_MAX,
  MD_STATS_FEED_SAMPLE,
  MD_STATS_PROBE,
  MD_STATS_RECHECK_MS,
  parseMdFeedStatsPayload,
  sampleFeedStats,
} from "../mangadex-stats";
import type { MangaDexEntryStat, MdFeedStatsPayload } from "../mangadex-stats";

const JsonString = Schema.fromJsonString(Schema.Unknown);

/** When the stored library was last read from MangaDex, in the object's key-value storage. */
const LIBRARY_AT_KEY = "md_library_at";

/** A MangaDex client for this object: every request waits its turn at the object's gate. */
const mangaDexClient = (host: SyncHost) =>
  fromPromise(() => getAuthAccessToken(host, "mangadex")).pipe(
    Effect.map((accessToken) =>
      createMangaDexClient({
        accessToken,
        userAgent: manifoldUserAgent("api"),
        throttle: host.mdThrottle,
      }),
    ),
  );

const chunks = <T>(items: readonly T[], size: number): readonly (readonly T[])[] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  );

const isReadingStatus = Schema.is(MangaDexReadingStatus);

// STORED FEEDS

/**
 * Every chapter of a title's feed, up to MD_STATS_FEED_MAX. `complete` is false when a page after
 * the first failed: the count is then too low, so the result answers one request but is not kept.
 */
const readWholeFeed = (client: MangaDexClient, mangaDexId: string) =>
  Effect.gen(function* () {
    const first = yield* client.feedChapters(mangaDexId, { limit: MD_STATS_FEED_SAMPLE });
    const items = [...first.items];
    const listed = Math.min(first.total ?? 0, MD_STATS_FEED_MAX);
    let complete = true;

    // The offset advances by the page size, not by the items kept, so a chapter the parser
    // dropped cannot shift every later page.
    for (let offset = MD_STATS_FEED_SAMPLE; offset < listed; offset += MD_STATS_FEED_SAMPLE) {
      const page = yield* Effect.result(
        client.feedChapters(mangaDexId, { limit: MD_STATS_FEED_SAMPLE, offset }),
      );

      if (Result.isFailure(page)) {
        complete = false;
        break;
      }

      if (page.success.items.length === 0) {
        break;
      }

      items.push(...page.success.items);
    }

    return { payload: sampleFeedStats({ ...first, items }), complete };
  });

/**
 * The stored feed with its newest chapters read again. New chapters come first in the feed, so
 * the newest MD_STATS_PROBE usually hold all of them; undefined when the merged feed does not
 * add up to the total MangaDex lists, because more arrived or some went.
 */
const probeFeed = (client: MangaDexClient, mangaDexId: string, stored: MdFeedStatsPayload) =>
  Effect.gen(function* () {
    const page = yield* client.feedChapters(mangaDexId, { limit: MD_STATS_PROBE });
    const newest = sampleFeedStats(page);
    const numbersById = { ...stored.numbersById, ...newest.numbersById };
    const expected = Math.min(newest.totalListed, MD_STATS_FEED_MAX);

    return Object.keys(numbersById).length === expected ? { ...newest, numbersById } : undefined;
  });

const storeFeed = (host: SyncHost, mangaDexId: string, payload: MdFeedStatsPayload) =>
  Effect.gen(function* () {
    host.ctx.storage.sql.exec(
      `INSERT INTO md_feed_stats (manga_id, payload, computed_at)
       VALUES (?, ?, ?)
       ON CONFLICT(manga_id) DO UPDATE SET payload = excluded.payload, computed_at = excluded.computed_at`,
      mangaDexId,
      yield* Schema.encodeEffect(JsonString)(payload),
      now(),
    );
  });

const storedFeeds = (host: SyncHost, mangaDexIds: readonly string[]) => {
  const feeds = new Map<string, { readonly payload: MdFeedStatsPayload; readonly at: number }>();

  for (const chunk of chunks(mangaDexIds, 100)) {
    const rows = host.ctx.storage.sql
      .exec<{ manga_id: string; payload: string; computed_at: number }>(
        `SELECT manga_id, payload, computed_at FROM md_feed_stats
         WHERE manga_id IN (${chunk.map(() => "?").join(",")})`,
        ...chunk,
      )
      .toArray();

    for (const row of rows) {
      const payload = parseMdFeedStatsPayload(row.payload);

      if (payload !== undefined) {
        feeds.set(row.manga_id, { payload, at: row.computed_at });
      }
    }
  }

  return feeds;
};

/** Read markers grouped by title; a title in a failed batch has none, so its stats are left out. */
const readMarkers = (client: MangaDexClient, mangaDexIds: readonly string[]) =>
  Effect.gen(function* () {
    const marks = new Map<string, ReadonlySet<string>>();
    const failed = new Set<string>();

    for (const chunk of chunks(mangaDexIds, 100)) {
      yield* client.readMarkersBulk(chunk).pipe(
        Effect.map((grouped) => {
          for (const [mangaId, ids] of Object.entries(grouped)) {
            marks.set(mangaId, new Set(ids));
          }
        }),
        Effect.catch(() =>
          Effect.sync(() => {
            for (const mangaId of chunk) {
              failed.add(mangaId);
            }
          }),
        ),
      );
    }

    return { marks, failed };
  });

/**
 * Reading stats for up to 100 titles. A title's stored feed is read again only when MangaDex
 * names another latest upload for it, or the feed is older than MD_STATS_RECHECK_MS, and then
 * from its newest end; a title without one is read whole. A title whose feed or read markers
 * could not be read is left out.
 */
const mangaDexStatsEffect = (host: SyncHost, mangaDexIds: readonly string[]) =>
  Effect.gen(function* () {
    const wanted = [...new Set(mangaDexIds)].filter((id) => id.length > 0).slice(0, 100);

    if (wanted.length === 0) {
      return {};
    }

    const client = yield* mangaDexClient(host);
    const stored = storedFeeds(host, wanted);
    // The markers depend on nothing below, so they are read while the feeds are.
    const markers = yield* Effect.forkChild(readMarkers(client, wanted));

    // The latest upload of every title, 100 a request. When MangaDex cannot say, a stored feed
    // is served as it is rather than sending more requests to an API that is failing.
    const uploads = yield* Effect.result(
      Effect.forEach(chunks(wanted, 100), (chunk) => client.listManga({ ids: chunk, limit: 100 })),
    );

    const latestUpload = new Map<string, string | null>();

    if (Result.isSuccess(uploads)) {
      for (const manga of uploads.success.flatMap((page) => page.items)) {
        latestUpload.set(manga.id, manga.latestUploadedChapter ?? null);
      }
    }

    const feeds = new Map<string, MdFeedStatsPayload>();
    const recheckBefore = now() - MD_STATS_RECHECK_MS;

    yield* Effect.forEach(
      wanted,
      (mangaDexId) =>
        Effect.gen(function* () {
          const known = stored.get(mangaDexId);
          const upload = latestUpload.get(mangaDexId) ?? null;

          if (
            known !== undefined &&
            (Result.isFailure(uploads) ||
              (known.payload.latestUploadedChapter === upload && known.at >= recheckBefore))
          ) {
            feeds.set(mangaDexId, known.payload);

            return;
          }

          const probed =
            known === undefined ? undefined : yield* probeFeed(client, mangaDexId, known.payload);

          const read =
            probed === undefined
              ? yield* readWholeFeed(client, mangaDexId)
              : { payload: probed, complete: true };

          const payload = { ...read.payload, latestUploadedChapter: upload };
          feeds.set(mangaDexId, payload);

          // Stored as each title finishes: a caller that gives up on a long batch leaves the
          // finished titles stored for its next request.
          if (read.complete) {
            yield* storeFeed(host, mangaDexId, payload);
          }
        }).pipe(Effect.ignore),
      { concurrency: MD_REQUEST_CONCURRENCY, discard: true },
    );

    const { marks, failed } = yield* Fiber.join(markers);
    const stats: Record<string, MangaDexEntryStat> = {};

    for (const mangaDexId of wanted) {
      const feed = feeds.get(mangaDexId);

      if (feed !== undefined && !failed.has(mangaDexId)) {
        stats[mangaDexId] = composeMangaDexEntryStat(feed, marks.get(mangaDexId));
      }
    }

    return stats;
  });

export const mangaDexStats = (
  host: SyncHost,
  mangaDexIds: readonly string[],
): Promise<Record<string, MangaDexEntryStat>> =>
  Effect.runPromise(mangaDexStatsEffect(host, mangaDexIds));

// STORED LIBRARY

type LibraryRow = {
  manga_id: string;
  status: string;
  title: string | null;
  cover_url: string | null;
  rated: number | null;
  rating: number | null;
  rating_created_at: string | null;
  entry_id: string | null;
};

const itemFromRow = (row: LibraryRow): MangaDexLibraryItem => ({
  mangaDexId: row.manga_id,
  status: row.status,
  entryId: row.entry_id,
  ...(row.title !== null && { title: row.title }),
  ...(row.cover_url !== null && { coverUrl: row.cover_url }),
  ...(row.rated !== null && { hasRating: row.rated === 1 }),
  ...(row.rated === 1 && row.rating !== null && { rating: row.rating }),
  ...(row.rated === 1 &&
    row.rating_created_at !== null && { ratingCreatedAt: row.rating_created_at }),
});

/** The stored library in MangaDex's order, each title with the registry entry linked to it now. */
const storedLibrary = (host: SyncHost, mangaDexIds?: readonly string[]) => {
  const select = `SELECT l.manga_id, l.status, l.title, l.cover_url, l.rated, l.rating,
         l.rating_created_at,
         (SELECT pl.entry_id FROM provider_links pl
          WHERE pl.provider = 'mangadex' AND pl.external_id = l.manga_id LIMIT 1) AS entry_id
       FROM md_library l`;

  if (mangaDexIds === undefined) {
    return host.ctx.storage.sql
      .exec<LibraryRow>(`${select} ORDER BY l.position`)
      .toArray()
      .map(itemFromRow);
  }

  return chunks(mangaDexIds, 100).flatMap((chunk) =>
    host.ctx.storage.sql
      .exec<LibraryRow>(
        `${select} WHERE l.manga_id IN (${chunk.map(() => "?").join(",")}) ORDER BY l.position`,
        ...chunk,
      )
      .toArray()
      .map(itemFromRow),
  );
};

const storeLibraryItem = (host: SyncHost, item: MangaDexLibraryItem, position: number) => {
  host.ctx.storage.sql.exec(
    `INSERT INTO md_library
       (manga_id, position, status, title, cover_url, rated, rating, rating_created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(manga_id) DO UPDATE SET
       status = excluded.status, title = excluded.title, cover_url = excluded.cover_url,
       rated = excluded.rated, rating = excluded.rating,
       rating_created_at = excluded.rating_created_at`,
    item.mangaDexId,
    position,
    item.status,
    item.title ?? null,
    item.coverUrl ?? null,
    item.hasRating === undefined ? null : Number(item.hasRating),
    item.rating ?? null,
    item.ratingCreatedAt ?? null,
  );
};

const nextPosition = (host: SyncHost) =>
  host.ctx.storage.sql
    .exec<{ next: number }>("SELECT COALESCE(MAX(position) + 1, 0) AS next FROM md_library")
    .toArray()[0]?.next ?? 0;

/** A title's status in the stored library; a title it does not hold yet goes last, untitled. */
const storeStatus = (host: SyncHost, mangaDexId: string, status: string) => {
  host.ctx.storage.sql.exec(
    `INSERT INTO md_library (manga_id, position, status) VALUES (?, ?, ?)
     ON CONFLICT(manga_id) DO UPDATE SET status = excluded.status`,
    mangaDexId,
    nextPosition(host),
    status,
  );
};

/**
 * A status MangaDex just accepted, so the stored library lists it without a refresh. Reads in
 * progress may have asked MangaDex before the change, so they are told of it too.
 */
export const storeMangaDexStatus = (host: SyncHost, mangaDexId: string, status: string) => {
  storeStatus(host, mangaDexId, status);

  for (const changes of host.mdStatusReads) {
    changes.set(mangaDexId, status);
  }
};

/**
 * Runs a read of MangaDex statuses with the statuses set since it began. A whole read takes
 * seconds between asking for the statuses and storing them; what it asked for is older than
 * these. Modeled in api/models/library-refresh.tla.ts.
 */
const withStatusChanges = <A, E, R>(
  host: SyncHost,
  read: (changes: ReadonlyMap<string, string>) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const changes = new Map<string, string>();
      host.mdStatusReads.add(changes);

      return changes;
    }),
    read,
    (changes) => Effect.sync(() => host.mdStatusReads.delete(changes)),
  );

const withStatus = (
  item: MangaDexLibraryItem,
  changes: ReadonlyMap<string, string>,
): MangaDexLibraryItem => ({ ...item, status: changes.get(item.mangaDexId) ?? item.status });

/**
 * Titles and statuses read from MangaDex, with their ratings and, for titles the stored library
 * has no title or cover for, those. Titles and covers are cosmetic and ratings best-effort: a
 * failed read keeps what was stored.
 */
const hydrate = (
  host: SyncHost,
  client: MangaDexClient,
  statuses: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const mangaDexIds = Object.keys(statuses);
    const known = new Map(storedLibrary(host, mangaDexIds).map((item) => [item.mangaDexId, item]));

    const missing = mangaDexIds.filter((id) => {
      const item = known.get(id);

      return item?.title === undefined || item.coverUrl === undefined;
    });

    const meta = new Map<string, { title?: string; coverUrl?: string }>();

    yield* Effect.forEach(
      chunks(missing, 100),
      (chunk) =>
        client.listManga({ ids: chunk, limit: 100 }).pipe(
          Effect.map((page) => {
            for (const manga of page.items) {
              meta.set(manga.id, { title: manga.title, coverUrl: manga.coverUrl });
            }
          }),
          Effect.ignore,
        ),
      { concurrency: MD_REQUEST_CONCURRENCY, discard: true },
    );

    // MangaDex takes about 1.5 s to answer 100 ratings, so one request at a time made a library
    // of 2,000 titles take over 20 s. The object's gate still spaces the requests.
    const ratings = yield* Effect.forEach(
      chunks(mangaDexIds, 100),
      (chunk) => client.getRatings(chunk),
      { concurrency: MD_REQUEST_CONCURRENCY },
    ).pipe(
      Effect.map((pages): Readonly<Record<string, MangaDexRating>> =>
        Object.fromEntries(pages.flatMap((page) => Object.entries(page))),
      ),
      Effect.option,
    );

    return mangaDexIds.map((mangaDexId): MangaDexLibraryItem => {
      const previous = known.get(mangaDexId);
      const fresh = meta.get(mangaDexId);
      const title = fresh?.title ?? previous?.title;
      const coverUrl = fresh?.coverUrl ?? previous?.coverUrl;

      const rating = Option.isSome(ratings) ? ratings.value[mangaDexId] : undefined;

      const rated = Option.isSome(ratings)
        ? {
            hasRating: rating !== undefined,
            ...(rating !== undefined && {
              rating: rating.rating,
              ratingCreatedAt: rating.createdAt,
            }),
          }
        : {
            ...(previous?.hasRating !== undefined && { hasRating: previous.hasRating }),
            ...(previous?.rating !== undefined && { rating: previous.rating }),
            ...(previous?.ratingCreatedAt !== undefined && {
              ratingCreatedAt: previous.ratingCreatedAt,
            }),
          };

      return {
        mangaDexId,
        status: statuses[mangaDexId] ?? "",
        entryId: previous?.entryId ?? null,
        ...(title !== undefined && { title }),
        ...(coverUrl !== undefined && { coverUrl }),
        ...rated,
      };
    });
  });

/** Every status read from MangaDex again and stored in its order in place of the last copy. */
const readWholeLibrary = (host: SyncHost, client: MangaDexClient) =>
  withStatusChanges(host, (changes) =>
    Effect.gen(function* () {
      const items = yield* hydrate(host, client, yield* client.readingStatuses());
      const listed = new Set(items.map((item) => item.mangaDexId));

      host.ctx.storage.transactionSync(() => {
        const added = storedLibrary(host, [...changes.keys()]).filter(
          (item) => !listed.has(item.mangaDexId),
        );

        host.ctx.storage.sql.exec("DELETE FROM md_library");

        for (const [position, item] of [...items, ...added].entries()) {
          storeLibraryItem(host, withStatus(item, changes), position);
        }

        host.ctx.storage.kv.put(LIBRARY_AT_KEY, now());
      });

      return storedLibrary(host);
    }),
  );

/** The stored library while it is younger than MD_LIBRARY_TTL_MS, read from MangaDex otherwise. */
const currentLibrary = (host: SyncHost, refresh: boolean) =>
  Effect.gen(function* () {
    const at = host.ctx.storage.kv.get<number>(LIBRARY_AT_KEY);

    if (!refresh && at !== undefined && now() - at < MD_LIBRARY_TTL_MS) {
      return storedLibrary(host);
    }

    return yield* readWholeLibrary(host, yield* mangaDexClient(host));
  });

/**
 * One status's shelf read from MangaDex and merged into the stored library: its titles take the
 * status, and titles stored with it that left the shelf are stored without one until the next
 * whole read says where they went.
 */
const readShelf = (host: SyncHost, status: MangaDexReadingStatus) =>
  Effect.gen(function* () {
    const client = yield* mangaDexClient(host);

    return yield* withStatusChanges(host, (changes) =>
      Effect.gen(function* () {
        const items = yield* hydrate(host, client, yield* client.readingStatuses({ status }));
        const shelved = new Set(items.map((item) => item.mangaDexId));

        host.ctx.storage.transactionSync(() => {
          for (const { mangaDexId, status: stored } of storedLibrary(host)) {
            if (stored === status && !shelved.has(mangaDexId) && !changes.has(mangaDexId)) {
              storeStatus(host, mangaDexId, "");
            }
          }

          for (const item of items) {
            storeLibraryItem(host, withStatus(item, changes), nextPosition(host));
          }
        });

        return storedLibrary(host).filter((item) => item.status === status);
      }),
    );
  });

const mangaDexLibraryEffect = (host: SyncHost, status?: string, refresh = false) =>
  isReadingStatus(status) ? readShelf(host, status) : currentLibrary(host, refresh);

export const mangaDexLibrary = (
  host: SyncHost,
  status?: string,
  refresh?: boolean,
): Promise<readonly MangaDexLibraryItem[]> =>
  Effect.runPromise(mangaDexLibraryEffect(host, status, refresh));

/**
 * One title read again from MangaDex: its status, title, cover and rating into the stored
 * library, and its whole feed into the stored stats.
 */
const refreshMangaDexTitleEffect = (host: SyncHost, mangaDexId: string) =>
  Effect.gen(function* () {
    const client = yield* mangaDexClient(host);

    const { item, manga } = yield* withStatusChanges(host, (changes) =>
      Effect.gen(function* () {
        const status = yield* client.readingStatus(mangaDexId);
        const details = yield* client.getManga(mangaDexId);
        const rating = (yield* client.getRatings([mangaDexId]))[mangaDexId];

        const read: MangaDexLibraryItem = {
          mangaDexId,
          status: status ?? "",
          entryId: null,
          title: details.title,
          ...(details.coverUrl !== undefined && { coverUrl: details.coverUrl }),
          hasRating: rating !== undefined,
          ...(rating !== undefined && {
            rating: rating.rating,
            ratingCreatedAt: rating.createdAt,
          }),
        };

        const current = withStatus(read, changes);
        storeLibraryItem(host, current, nextPosition(host));

        return { item: current, manga: details };
      }),
    );

    const read = yield* readWholeFeed(client, mangaDexId);
    const feed = { ...read.payload, latestUploadedChapter: manga.latestUploadedChapter ?? null };

    if (read.complete) {
      yield* storeFeed(host, mangaDexId, feed);
    }

    const markers = yield* readMarkers(client, [mangaDexId]);

    return {
      item: storedLibrary(host, [mangaDexId])[0] ?? item,
      stat: markers.failed.has(mangaDexId)
        ? null
        : composeMangaDexEntryStat(feed, markers.marks.get(mangaDexId)),
    };
  });

export const refreshMangaDexTitle = (
  host: SyncHost,
  mangaDexId: string,
): Promise<MangaDexTitleRefresh> => Effect.runPromise(refreshMangaDexTitleEffect(host, mangaDexId));

const mangaDexLibrarySummaryEffect = (host: SyncHost) =>
  Effect.gen(function* () {
    const library = yield* currentLibrary(host, false);
    const statusCounts = new Map<string, number>();
    let rated = 0;
    let ratingSum = 0;

    for (const item of library) {
      const status = item.status === "" ? "unset" : item.status;
      statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);

      if (item.hasRating === true && item.rating !== undefined) {
        rated += 1;
        ratingSum += item.rating;
      }
    }

    return {
      total: library.length,
      statuses: Object.fromEntries(statusCounts),
      rated,
      meanRating: rated > 0 ? ratingSum / rated : null,
      linkedToRegistry: library.filter((item) => item.entryId !== null).length,
    };
  });

export const mangaDexLibrarySummary = (host: SyncHost): Promise<MangaDexLibrarySummary> =>
  Effect.runPromise(mangaDexLibrarySummaryEffect(host));

const mangaDexFeedEffect = (host: SyncHost, limit: number, offset: number) =>
  Effect.gen(function* () {
    const client = yield* mangaDexClient(host);

    return yield* client.followedFeed({ limit, offset });
  });

export const mangaDexFeed = (
  host: SyncHost,
  limit: number,
  offset: number,
): Promise<MangaDexPaged<MangaDexChapter>> =>
  Effect.runPromise(mangaDexFeedEffect(host, limit, offset));

const setMangaDexStatusEffect = (
  host: SyncHost,
  mangaDexId: string,
  input: SetMangaDexStatusInput,
) =>
  Effect.gen(function* () {
    const client = yield* mangaDexClient(host);
    yield* client.updateReadingStatus(mangaDexId, input.status);
    storeMangaDexStatus(host, mangaDexId, input.status ?? "");
  });

export const setMangaDexStatus = (
  host: SyncHost,
  mangaDexId: string,
  input: SetMangaDexStatusInput,
): Promise<void> => Effect.runPromise(setMangaDexStatusEffect(host, mangaDexId, input));

export const entryByProvider = (
  host: SyncHost,
  provider: string,
  externalId: string,
): Promise<RegistryEntry | undefined> =>
  Effect.runPromise(
    Effect.sync(() => {
      const row = host.ctx.storage.sql
        .exec<{ entry_id: string }>(
          `SELECT pl.entry_id FROM provider_links pl
           JOIN canonical_entries ce ON ce.id = pl.entry_id
           WHERE pl.provider = ? AND pl.external_id = ? AND ce.tombstoned_at IS NULL`,
          provider,
          externalId,
        )
        .toArray()[0];

      return row ? readEntry(host, row.entry_id, false) : undefined;
    }),
  );

const mangaDexCurrentUserEffect = (host: SyncHost) =>
  Effect.gen(function* () {
    const client = yield* mangaDexClient(host);

    return yield* client.currentUser;
  });

export const mangaDexCurrentUser = (host: SyncHost): Promise<{ id: string; name?: string }> =>
  Effect.runPromise(mangaDexCurrentUserEffect(host));

const mangaDexReadMarkersEffect = (host: SyncHost, mangaDexId: string) =>
  Effect.gen(function* () {
    const client = yield* mangaDexClient(host);

    return yield* client.readMarkers(mangaDexId);
  });

export const mangaDexReadMarkers = (
  host: SyncHost,
  mangaDexId: string,
): Promise<readonly string[]> => Effect.runPromise(mangaDexReadMarkersEffect(host, mangaDexId));
