/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex; modifications Copyright © 2026 Jorge Fernando Álava. */
/* Last modified by Manifold on 2026-11-12. See ATTRIBUTIONS.md. */
// Bundled into the Paperback tracker, which stays as small as possible: the
// global JSON costs nothing, while @manifold/json/text adds Schema codecs.
/** @effect-diagnostics globalJson:off */

import { ContentRating } from "@paperback/types";
import type { SourceManga, TrackedMangaChapterReadAction } from "@paperback/types";

import { isFiniteNumber, isJsonObject, isString } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import {
  errorMessage,
  isAniListServiceFailure,
  ContentProvider,
} from "@manifold/paperback-runtime";
import type { PersonalReadInput, PersonalReadingProgress } from "@manifold/paperback-runtime";
import { Clock, Effect, Result, Schema } from "effect";
import { fromPromise, ProgressPushRefused, trackerError } from "./effect-error.js";

export interface ReadQueueDeps {
  readonly recordRead: (
    entryId: string,
    input: PersonalReadInput,
  ) => Promise<PersonalReadingProgress>;
  readonly pushProgress: (sourceManga: SourceManga, chapterNumber: number) => Promise<boolean>;
}

interface ChapterProvenance {
  readonly provider: PersonalReadInput["provider"];
  readonly chapterKey: string;
}

// AniList progress pushes that threw (HTTP 429, offline, rate limit) are
// queued durably in Application state — surviving restarts — and retried,
// coalesced to the highest chapter per manga, on later read-queue activity.
// A `false` return means there is nothing to push to (no token/link), not a
// transient failure, so it is never queued: queueing it would accumulate dead
// entries that retry forever. The next read of that manga re-pushes anyway.
// Recorded reads never fail because of a progress-push failure, and pushes
// never touch list status (DROPPED stays DROPPED).
//
// Only the fields the push reads (mangaId + additionalInfo) are persisted —
// never thumbnails, synopses, or titles — keeping the state payload small.
interface PendingProgressEntry {
  readonly sourceManga: SourceManga;
  readonly chapterNum: number;
  readonly at: number;
  /** Retries that AniList answered and refused. */
  readonly attempts: number;
}

type PendingProgressMap = { [mangaId: string]: PendingProgressEntry };

const PENDING_PROGRESS_KEY = "manifold.pending-progress";
const PENDING_PROGRESS_MAX = 200;

// A push AniList keeps refusing (the title is gone, the request is invalid)
// would otherwise cost one request on every run for good.
const PENDING_PROGRESS_MAX_ATTEMPTS = 5;

const decodePendingSourceManga = (value: JsonValue | undefined): SourceManga | undefined => {
  if (!isJsonObject(value)) {
    return undefined;
  }

  const mangaId = value["mangaId"];
  const mangaInfo = value["mangaInfo"];

  if (!isString(mangaId) || mangaId.length === 0 || !isJsonObject(mangaInfo)) {
    return undefined;
  }

  const contentRating = mangaInfo["contentRating"];

  if (
    contentRating !== undefined &&
    contentRating !== ContentRating.EVERYONE &&
    contentRating !== ContentRating.MATURE &&
    contentRating !== ContentRating.ADULT
  ) {
    return undefined;
  }

  const additionalInfoValue = mangaInfo["additionalInfo"];
  let additionalInfo: Record<string, string> | undefined;

  if (additionalInfoValue !== undefined && additionalInfoValue !== null) {
    if (!isJsonObject(additionalInfoValue)) {
      return undefined;
    }

    const decoded: Record<string, string> = {};

    for (const [key, field] of Object.entries(additionalInfoValue)) {
      if (!isString(field)) {
        return undefined;
      }

      decoded[key] = field;
    }

    additionalInfo = decoded;
  }

  return {
    mangaId,
    mangaInfo: {
      thumbnailUrl: "",
      synopsis: "",
      primaryTitle: "",
      secondaryTitles: [],
      contentRating: contentRating ?? ContentRating.EVERYONE,
      ...(additionalInfo !== undefined && { additionalInfo }),
    },
  };
};

const readPendingProgress = (): PendingProgressMap => {
  const raw = Application.getState(PENDING_PROGRESS_KEY);

  if (!isString(raw)) {
    return {};
  }

  try {
    // queueProgress wrote this state on this device; malformed entries are skipped below.
    const parsed: unknown = JSON.parse(raw);

    if (!isJsonObject(parsed)) {
      return {};
    }

    const entries: [string, PendingProgressEntry][] = [];

    for (const [mangaId, value] of Object.entries(parsed)) {
      if (!isJsonObject(value)) {
        continue;
      }

      const sourceManga = decodePendingSourceManga(value["sourceManga"]);

      if (
        sourceManga === undefined ||
        sourceManga.mangaId !== mangaId ||
        !isFiniteNumber(value["chapterNum"]) ||
        value["chapterNum"] < 0 ||
        !isFiniteNumber(value["at"]) ||
        value["at"] < 0
      ) {
        continue;
      }

      const attempts = value["attempts"];

      entries.push([
        mangaId,
        {
          sourceManga,
          chapterNum: value["chapterNum"],
          at: value["at"],
          // Entries queued before retries were counted start at zero.
          attempts: isFiniteNumber(attempts) && attempts > 0 ? attempts : 0,
        },
      ]);
    }

    const cleaned = Object.fromEntries(entries);

    if (entries.length !== Object.keys(parsed).length) {
      Application.setState(JSON.stringify(cleaned), PENDING_PROGRESS_KEY);
    }

    return cleaned;
  } catch {
    return {};
  }
};

/** Projects a live SourceManga down to what a progress push reads. */
const slimSourceManga = (manga: SourceManga): SourceManga => ({
  mangaId: manga.mangaId,
  mangaInfo: {
    thumbnailUrl: "",
    synopsis: "",
    primaryTitle: "",
    secondaryTitles: [],
    contentRating: manga.mangaInfo.contentRating,
    ...(manga.mangaInfo.additionalInfo && { additionalInfo: manga.mangaInfo.additionalInfo }),
  },
});

const queueProgress = (mangaId: string, entry: PendingProgressEntry): void => {
  const pending = readPendingProgress();
  const existing = pending[mangaId];

  if (existing !== undefined && existing.chapterNum >= entry.chapterNum) {
    return;
  }

  const ids = Object.keys(pending);

  if (!pending[mangaId] && ids.length >= PENDING_PROGRESS_MAX) {
    let oldest: { readonly id: string; readonly at: number } | undefined;

    for (const [id, queued] of Object.entries(pending)) {
      if (oldest === undefined || queued.at < oldest.at) {
        oldest = { id, at: queued.at };
      }
    }

    if (oldest !== undefined) {
      delete pending[oldest.id];
    }
  }

  pending[mangaId] = entry;
  Application.setState(JSON.stringify(pending), PENDING_PROGRESS_KEY);
};

const acknowledgeProgress = (mangaId: string, chapterNum: number): void => {
  const pending = readPendingProgress();
  const existing = pending[mangaId];

  if (existing === undefined || existing.chapterNum > chapterNum) {
    return;
  }

  delete pending[mangaId];
  Application.setState(JSON.stringify(pending), PENDING_PROGRESS_KEY);
};

/** Counts a retry AniList refused and drops the entry at the limit. Returns whether it was dropped. */
const countFailedRetry = (mangaId: string, entry: PendingProgressEntry): boolean => {
  const pending = readPendingProgress();

  if (pending[mangaId]?.chapterNum !== entry.chapterNum) {
    // A newer read replaced the entry while this retry was in flight.
    return false;
  }

  const attempts = entry.attempts + 1;
  const dropped = attempts >= PENDING_PROGRESS_MAX_ATTEMPTS;

  if (dropped) {
    delete pending[mangaId];
  } else {
    pending[mangaId] = { ...entry, attempts };
  }

  Application.setState(JSON.stringify(pending), PENDING_PROGRESS_KEY);

  return dropped;
};

/**
 * One progress push. A rejection that says AniList is unreachable, rate
 * limiting or refusing the token keeps its class: the next push in the same
 * run would meet the same answer, after waiting out the client's backoff.
 */
const attemptPush = (
  pushProgress: ReadQueueDeps["pushProgress"],
  sourceManga: SourceManga,
  chapterNum: number,
) =>
  Effect.result(
    Effect.tryPromise({
      try: () => pushProgress(sourceManga, chapterNum),
      catch: (cause) =>
        isAniListServiceFailure(cause) || cause instanceof ProgressPushRefused
          ? cause
          : trackerError(errorMessage(cause)),
    }),
  );

const flushPendingProgressEffect = (
  pushProgress: ReadQueueDeps["pushProgress"],
  skip?: ReadonlySet<string>,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    const pending = readPendingProgress();
    let pushed = 0;

    for (const [mangaId, entry] of Object.entries(pending)) {
      if (skip?.has(mangaId)) {
        continue;
      }

      const outcome = yield* attemptPush(pushProgress, entry.sourceManga, entry.chapterNum);

      if (Result.isFailure(outcome)) {
        yield* Effect.logError(
          `[manifold] anilist progress retry failed:${mangaId}:${errorMessage(outcome.failure)}`,
        );

        if (isAniListServiceFailure(outcome.failure)) {
          // Not about this entry: leave it and the rest queued for a later
          // run, without counting an attempt.
          break;
        }

        // Anything else (the Manifold lookup failed) stays queued, uncounted.
        if (outcome.failure instanceof ProgressPushRefused && countFailedRetry(mangaId, entry)) {
          yield* Effect.logError(`[manifold] anilist progress retry dropped:${mangaId}`);
        }

        continue;
      }

      if (outcome.success) {
        acknowledgeProgress(mangaId, entry.chapterNum);
        pushed += 1;
        yield* Effect.logInfo(`[manifold] anilist progress retry:${mangaId}:${entry.chapterNum}`);
      } else {
        // There is no token or AniList link to retry. Drop the stale entry so
        // it does not remain in durable state forever.
        acknowledgeProgress(mangaId, entry.chapterNum);
        yield* Effect.logInfo(`[manifold] anilist progress retry skipped:${mangaId}`);
      }
    }

    return pushed;
  });

const isContentProvider = Schema.is(ContentProvider);

// Any installed Paperback source records reads under its source ID lowercased
// (MangaDex → mangadex, XCOMIC → xcomic); registry identity comes from the
// entry's AniList/MAL canonical, never from the chapter source.
const chapterProvenance = (chapterSourceId: string, sourceChapterId: string): ChapterProvenance => {
  const provider = chapterSourceId.toLowerCase();

  if (!isContentProvider(provider)) {
    throw trackerError(
      `Chapter source ID "${chapterSourceId}" is not a valid provider name (expected letters, digits, ".", "_" or "-", up to 64 characters)`,
    );
  }

  return { provider, chapterKey: `${provider}:${sourceChapterId}` };
};

const processReadActionsEffect = (
  actions: readonly TrackedMangaChapterReadAction[],
  deps: ReadQueueDeps,
): Effect.Effect<{ successfulItems: string[]; failedItems: string[] }> =>
  Effect.gen(function* () {
    yield* Effect.logInfo(`[manifold] read queue received:${actions.length}`);

    const successfulItems: string[] = [];
    const failedItems: string[] = [];

    const maxByManga = new Map<
      string,
      { readonly sourceManga: SourceManga; readonly chapterNum: number }
    >();

    for (const action of actions) {
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          yield* Effect.logInfo(
            `[manifold] read action:${action.id}:${action.chapterSourceId}:${action.chapterMangaId}:${action.sourceManga.mangaId}`,
          );
          const sourceChapterId = action.readChapter?.chapterId ?? action.chapterId;

          if (!sourceChapterId) {
            return yield* trackerError("Chapter read action has no source chapter ID");
          }

          if (!action.chapterMangaId) {
            return yield* trackerError("Chapter read action has no source manga ID");
          }

          const provenance = yield* Effect.try({
            try: () => chapterProvenance(action.chapterSourceId, sourceChapterId),
            catch: (cause) => trackerError(errorMessage(cause)),
          });

          const recorded = yield* fromPromise(() =>
            deps.recordRead(action.sourceManga.mangaId, {
              eventId: action.id,
              chapterKey: provenance.chapterKey,
              chapterNumber: action.chapterNum,
              provider: provenance.provider,
              sourceMangaId: action.chapterMangaId,
              sourceChapterId,
              readAt: action.creationDate.getTime(),
              ...(!(action.chapterVolume === undefined) && { volumeNumber: action.chapterVolume }),
            }),
          );

          yield* Effect.logInfo(`[manifold] read queued:${sourceChapterId}`);

          // The registry answers with its high-water mark, which never regresses.
          // Push that, so re-reading an old chapter cannot lower AniList progress.
          const num = recorded.chapterNumber ?? action.chapterNum;

          if (isFiniteNumber(num) && num >= 0) {
            const current = maxByManga.get(action.sourceManga.mangaId);

            if (!current || num > current.chapterNum) {
              maxByManga.set(action.sourceManga.mangaId, {
                sourceManga: action.sourceManga,
                chapterNum: num,
              });
            }
          }

          return action.id;
        }),
      );

      if (Result.isSuccess(outcome)) {
        successfulItems.push(outcome.success);
      } else {
        failedItems.push(action.id);
        yield* Effect.logError(
          `[manifold] read queue failed:${action.id}:${errorMessage(outcome.failure)}`,
        );
      }
    }

    const attempted = new Set<string>();
    // Set once AniList is unreachable, rate limiting or refusing the token.
    // Every later push in this run is then queued without being sent.
    let aniListUnavailable = false;

    for (const [mangaId, max] of maxByManga) {
      attempted.add(mangaId);

      if (aniListUnavailable) {
        queueProgress(mangaId, {
          sourceManga: slimSourceManga(max.sourceManga),
          chapterNum: max.chapterNum,
          at: yield* Clock.currentTimeMillis,
          attempts: 0,
        });
        continue;
      }

      const outcome = yield* attemptPush(deps.pushProgress, max.sourceManga, max.chapterNum);

      if (Result.isSuccess(outcome)) {
        if (outcome.success) {
          acknowledgeProgress(mangaId, max.chapterNum);
          yield* Effect.logInfo(`[manifold] anilist progress:${mangaId}:${max.chapterNum}`);
        }
        // A `false` return means there is nothing to push to (no token/link),
        // not a transient failure — never queue it. The next read re-pushes.
      } else {
        queueProgress(mangaId, {
          sourceManga: slimSourceManga(max.sourceManga),
          chapterNum: max.chapterNum,
          at: yield* Clock.currentTimeMillis,
          attempts: 0,
        });
        yield* Effect.logError(
          `[manifold] anilist progress failed:${mangaId}:${errorMessage(outcome.failure)}`,
        );
        aniListUnavailable = isAniListServiceFailure(outcome.failure);
      }
    }

    // Retry queued AniList progress pushes (429s, offline) from earlier runs.
    // Entries attempted above are skipped: they just failed or succeeded, so
    // retrying them in the same tick only doubles upstream load during a
    // rate-limit window. Fresh acknowledgements already cleared superseded ones.
    if (!aniListUnavailable) {
      yield* flushPendingProgressEffect(deps.pushProgress, attempted);
    }

    return { successfulItems, failedItems };
  });

export const processReadActions = (
  actions: readonly TrackedMangaChapterReadAction[],
  deps: ReadQueueDeps,
): Promise<{ successfulItems: string[]; failedItems: string[] }> =>
  Effect.runPromise(processReadActionsEffect(actions, deps));
