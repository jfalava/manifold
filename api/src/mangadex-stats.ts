import { DateTime, Effect } from "effect";
import { isFiniteNumber, isJsonObject, isString, numberField, objectField } from "@manifold/json";
import type { JsonObject } from "@manifold/json";
import { parseJsonText } from "@manifold/json/text";

export const MD_STATS_CONCURRENCY = 4;
export const MD_STATS_FEED_SAMPLE = 500;

/**
 * The newest chapters read to check a title whose feed is stored: when one of them is known, the
 * rest of the feed is too. Most checks end on this one page.
 */
export const MD_STATS_PROBE = 50;

/**
 * How long a stored feed is trusted while the title's latest upload is unchanged. That marker
 * misses some uploads, and names a scheduled chapter before the feed lists it, so a title on
 * screen is checked at least this often.
 */
export const MD_STATS_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** MangaDex refuses a feed offset + limit above 10 000; longer feeds are counted up to here. */
export const MD_STATS_FEED_MAX = 10_000;

export interface MdFeedChapter {
  readonly id: string;
  readonly chapterNumber?: number;
  readonly publishedAt?: number;
}

export interface MdFeedPage {
  readonly total?: number;
  readonly items: readonly MdFeedChapter[];
}

export interface MdFeedStatsPayload {
  readonly totalListed: number;
  readonly latestChapter: number | null;
  readonly latestPublishedAt: number | null;
  /**
   * chapter id → chapter number for every feed chapter read, up to MD_STATS_FEED_MAX; "" for a
   * chapter without a number, which is known but never counted as read.
   */
  readonly numbersById: Readonly<Record<string, string>>;
  /** The title's latest upload on MangaDex when the feed was read; another one means new chapters. */
  readonly latestUploadedChapter: string | null;
}

export interface MangaDexEntryStat {
  readonly lastRead: number | null;
  readonly readChapters: number | null;
  readonly totalListed: number | null;
  readonly latestChapter: number | null;
  readonly latestDate: string | null;
  readonly percent: number | null;
}

/** Run `worker` over `items` with at most `concurrency` in flight. */
export const mapWithConcurrency = <T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> =>
  Effect.runPromise(
    Effect.forEach(items, (item) => Effect.promise(() => worker(item)), {
      concurrency: Math.max(1, concurrency),
      discard: true,
    }),
  );

export const sampleFeedStats = (page: MdFeedPage): MdFeedStatsPayload => {
  const newest = page.items[0];

  return {
    totalListed: page.total ?? page.items.length,
    latestChapter: newest?.chapterNumber ?? null,
    latestPublishedAt: newest?.publishedAt ?? null,
    numbersById: Object.fromEntries(
      page.items.map((chapter) => [chapter.id, String(chapter.chapterNumber ?? "")] as const),
    ),
    latestUploadedChapter: null,
  };
};

const stringRecord = (value: JsonObject): Readonly<Record<string, string>> | undefined => {
  const numbersById: Record<string, string> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (!isString(entry)) {
      return undefined;
    }

    numbersById[key] = entry;
  }

  return numbersById;
};

const nullableNumber = (record: JsonObject, key: string): number | null | undefined => {
  const value = record[key];

  if (value === null) {
    return null;
  }

  if (value === undefined) {
    return null;
  }

  return isFiniteNumber(value) ? value : undefined;
};

export const parseMdFeedStatsPayload = (text: string): MdFeedStatsPayload | undefined => {
  const parsed = parseJsonText(text);

  if (!isJsonObject(parsed)) {
    return undefined;
  }

  const totalListed = numberField(parsed, "totalListed");
  const latestChapter = nullableNumber(parsed, "latestChapter");
  const latestPublishedAt = nullableNumber(parsed, "latestPublishedAt");
  const numbers = objectField(parsed, "numbersById");
  const numbersById = numbers === undefined ? undefined : stringRecord(numbers);

  if (
    totalListed === undefined ||
    latestChapter === undefined ||
    latestPublishedAt === undefined ||
    numbersById === undefined
  ) {
    return undefined;
  }

  const uploaded = parsed.latestUploadedChapter;

  return {
    totalListed,
    latestChapter,
    latestPublishedAt,
    numbersById,
    // Feeds stored before the marker was kept have none, and are checked once on their next read.
    latestUploadedChapter: isString(uploaded) ? uploaded : null,
  };
};

/** A title's stats from its stored feed and its read markers, the chapter ids read. */
export const composeMangaDexEntryStat = (
  feed: MdFeedStatsPayload,
  marks: ReadonlySet<string> | undefined,
): MangaDexEntryStat => {
  let lastRead: number | null = null;
  let readChapters = 0;

  for (const chapterId of marks ?? []) {
    const numberText = feed.numbersById[chapterId];

    if (numberText === undefined || numberText === "") {
      continue;
    }

    readChapters += 1;
    const parsed = Number.parseFloat(numberText);

    if (Number.isFinite(parsed) && (lastRead === null || parsed > lastRead)) {
      lastRead = parsed;
    }
  }

  return {
    lastRead,
    readChapters,
    totalListed: feed.totalListed,
    latestChapter: feed.latestChapter,
    latestDate:
      feed.latestPublishedAt === null
        ? null
        : DateTime.formatIsoDateUtc(DateTime.makeUnsafe(feed.latestPublishedAt)),
    percent:
      feed.totalListed > 0
        ? Math.min(100, Math.round((readChapters / feed.totalListed) * 100))
        : null,
  };
};
