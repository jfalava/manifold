/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalDate:off */
/** @effect-diagnostics globalJson:off */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContentRating } from "@paperback/types";
import type { SourceManga, TrackedMangaChapterReadAction } from "@paperback/types";
import { AniListUnavailableError } from "@manifold/paperback-runtime";
import type { PersonalReadInput, PersonalReadingProgress } from "@manifold/paperback-runtime";

import { ProgressPushRefused } from "../src/MANIFOLD/effect-error.js";
import { processReadActions } from "../src/MANIFOLD/read-queue.js";
import type { ReadQueueDeps } from "../src/MANIFOLD/read-queue.js";

// Installs the Application global stub backed by an in-memory map.
import {
  applicationState,
  PENDING_PROGRESS_KEY_SAFE,
  readStoredObject,
} from "./managed-collections-fixtures";

beforeEach(() => {
  applicationState.clear();
});

const manga = (id: string): SourceManga => ({
  mangaId: id,
  mangaInfo: {
    thumbnailUrl: "",
    synopsis: "",
    primaryTitle: id,
    secondaryTitles: [],
    contentRating: ContentRating.EVERYONE,
    additionalInfo: {},
  },
});

// The queue reads only chapterNumber from what the registry recorded.
const recorded = (chapterNumber?: number): PersonalReadingProgress => {
  const progress = { entryId: "entry", chapterKey: "chapter", readAt: 0, version: 1 };

  return chapterNumber === undefined ? progress : { ...progress, chapterNumber };
};

const action = (
  id: string,
  chapterId: string,
  chapterNum: number | undefined,
  mangaId = "anilist:141756",
  chapterSourceId = "MangaDex",
  chapterMangaId = "manga-id",
): TrackedMangaChapterReadAction => {
  const read: TrackedMangaChapterReadAction = {
    id,
    chapterId,
    chapterSourceId,
    chapterMangaId,
    chapterNum: chapterNum ?? 0,
    creationDate: new Date(0),
    errorCount: 0,
    sourceManga: manga(mangaId),
  };

  if (chapterNum === undefined) {
    // The Paperback host can deliver actions without chapterNum despite the declared type.
    Reflect.deleteProperty(read, "chapterNum");
  }

  return read;
};

describe("processReadActions", () => {
  it("records every read but pushes AniList once with the highest chapter", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    const result = await processReadActions(
      [action("a3", "c163", 163), action("a2", "c162", 162), action("a1", "c1", 1)],
      { recordRead, pushProgress },
    );

    expect(result.successfulItems).toEqual(["a3", "a2", "a1"]);
    expect(result.failedItems).toEqual([]);
    expect(recordRead).toHaveBeenCalledTimes(3);
    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(163);
  });

  it("keeps the batch max when a later action has a lower chapter", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    await processReadActions(
      [action("a1", "c5", 5), action("a2", "c9", 9), action("a3", "c2", 2)],
      {
        recordRead,
        pushProgress,
      },
    );

    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(9);
  });

  it("pushes the registry high-water mark when an older chapter is re-read", async () => {
    // The registry is at chapter 120 and refuses to regress; it answers with that mark.
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded(120));
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    await processReadActions([action("reread", "c5", 5)], { recordRead, pushProgress });

    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(120);
  });

  it("failed personal API reads are reported and excluded from the AniList max", async () => {
    const recordRead = vi
      .fn<ReadQueueDeps["recordRead"]>()
      .mockImplementation((_entryId: string, input: PersonalReadInput) =>
        input.eventId === "bad"
          ? Promise.reject(new Error("HTTP 502"))
          : Promise.resolve(recorded()),
      );

    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    const result = await processReadActions(
      [action("good", "c10", 10), action("bad", "c11", 11), action("low", "c3", 3)],
      { recordRead, pushProgress },
    );

    expect(result.failedItems).toEqual(["bad"]);
    expect(result.successfulItems).toEqual(["good", "low"]);
    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(10);
  });

  it("pushes once per manga and durably queues thrown progress push failures", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi
      .fn<ReadQueueDeps["pushProgress"]>()
      .mockRejectedValue(new Error("AniList error: Too Many Requests."));

    const result = await processReadActions(
      [action("a", "c1", 4, "anilist:1"), action("b", "c2", 7, "anilist:2")],
      { recordRead, pushProgress },
    );

    expect(result.successfulItems).toEqual(["a", "b"]);
    expect(result.failedItems).toEqual([]);
    // Two immediate pushes only: the same-tick flush skips just-attempted
    // entries instead of doubling upstream load during a rate-limit window.
    expect(pushProgress).toHaveBeenCalledTimes(2);

    const queued = readStoredObject(PENDING_PROGRESS_KEY_SAFE);

    expect(queued["anilist:1"]).toMatchObject({ chapterNum: 4 });
    expect(queued["anilist:2"]).toMatchObject({ chapterNum: 7 });
    // Only the fields the push reads are persisted — no thumbnails or prose.
    expect(queued["anilist:1"]).toMatchObject({
      sourceManga: {
        mangaId: "anilist:1",
        mangaInfo: { thumbnailUrl: "", synopsis: "", primaryTitle: "" },
      },
    });
  });

  it("stops pushing for the rest of the run once AniList is rate limiting", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:8": { sourceManga: manga("anilist:8"), chapterNum: 3, at: 1 },
        "anilist:9": { sourceManga: manga("anilist:9"), chapterNum: 6, at: 2 },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());

    // What the shared AniList client rejects with after its own 429 backoff.
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockRejectedValue(
      new AniListUnavailableError({
        reason: "rate_limited",
        message: "AniList kept rate limiting after repeated backoff",
      }),
    );

    const result = await processReadActions(
      [action("a", "c1", 4, "anilist:1"), action("b", "c2", 7, "anilist:2")],
      { recordRead, pushProgress },
    );

    expect(result.successfulItems).toEqual(["a", "b"]);
    expect(result.failedItems).toEqual([]);
    // One push met the rate limit; the other three wait for a later run
    // instead of each sitting through the same backoff.
    expect(pushProgress).toHaveBeenCalledTimes(1);

    const queued = readStoredObject(PENDING_PROGRESS_KEY_SAFE);

    expect(new Set(Object.keys(queued))).toEqual(
      new Set(["anilist:1", "anilist:2", "anilist:8", "anilist:9"]),
    );
    expect(queued["anilist:2"]).toMatchObject({ chapterNum: 7 });
  });

  it("stops retrying queued pushes once AniList is unreachable", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:8": { sourceManga: manga("anilist:8"), chapterNum: 3, at: 1 },
        "anilist:9": { sourceManga: manga("anilist:9"), chapterNum: 6, at: 2 },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());

    const pushProgress = vi
      .fn<ReadQueueDeps["pushProgress"]>()
      .mockRejectedValue(
        new AniListUnavailableError({ reason: "transport", message: "AniList request failed" }),
      );

    await processReadActions([], { recordRead, pushProgress });

    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(Object.keys(readStoredObject(PENDING_PROGRESS_KEY_SAFE))).toEqual([
      "anilist:8",
      "anilist:9",
    ]);
  });

  it("never queues a false push (no token/link): the next read re-pushes", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(false);

    const result = await processReadActions([action("a", "c5", 5, "anilist:1")], {
      recordRead,
      pushProgress,
    });

    expect(result.successfulItems).toEqual(["a"]);
    expect(result.failedItems).toEqual([]);
    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(applicationState.get(PENDING_PROGRESS_KEY_SAFE)).toBeUndefined();
  });

  it("skips queued entries with a missing manga ID instead of retrying forever", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:1": {
          sourceManga: { mangaId: "", mangaInfo: {} },
          chapterNum: 9,
          at: 1,
        },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    await processReadActions([], { recordRead, pushProgress });

    expect(pushProgress).not.toHaveBeenCalled();
  });

  it("skips queued entries with malformed additional info instead of pushing them", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:1": {
          sourceManga: {
            mangaId: "anilist:1",
            mangaInfo: {
              contentRating: "SAFE",
              additionalInfo: { libraryEntryId: 42 },
            },
          },
          chapterNum: 9,
          at: 1,
        },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    await processReadActions([], { recordRead, pushProgress });

    expect(pushProgress).not.toHaveBeenCalled();
  });

  it("skips actions without a source chapter ID and actions without chapter numbers still sync reads", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    const result = await processReadActions(
      [action("no-chapter-id", "", 5), action("no-num", "c7", undefined)],
      { recordRead, pushProgress },
    );

    expect(result.failedItems).toEqual(["no-chapter-id"]);
    expect(result.successfulItems).toEqual(["no-num"]);
    expect(recordRead).toHaveBeenCalledTimes(1);
    expect(pushProgress).not.toHaveBeenCalled();
  });

  it("rejects malformed source IDs without advancing progress and routes native MangaDex reads", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>(
      async (_sourceManga: SourceManga, _chapterNum: number) => true,
    );

    const result = await processReadActions(
      [
        action("a", "8295088", 99, "anilist:141756", "Asura Scans", "bad-manga"),
        action("b", "df2e5603-uuid", 13, "anilist:141756", "MangaDex", "md-manga"),
      ],
      { recordRead, pushProgress },
    );

    expect(result).toEqual({ successfulItems: ["b"], failedItems: ["a"] });
    expect(recordRead).toHaveBeenCalledTimes(1);
    expect(recordRead.mock.calls[0]?.[1]).toMatchObject({
      provider: "mangadex",
      chapterKey: "mangadex:df2e5603-uuid",
      sourceMangaId: "md-manga",
      sourceChapterId: "df2e5603-uuid",
    });
    // A rejected source must not push its higher chapter number to AniList.
    expect(pushProgress).toHaveBeenCalledTimes(1);
    const progressCall = pushProgress.mock.calls[0];
    expect(progressCall?.[0]?.mangaId).toBe("anilist:141756");
    expect(progressCall?.[1]).toBe(13);
  });

  it("records any Paperback source under its lowercased source ID", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>(
      async (_sourceManga: SourceManga, _chapterNum: number) => true,
    );

    const result = await processReadActions(
      [
        action("nato", "chapter-12", 12, "uuid-nato", "MangaNato", "a-couple-of-cuckoos"),
        action("xc", "7945217c", 30, "uuid-xc", "XCOMIC", "rg2zpm"),
        action("kg", "kg-ch-4", 4, "uuid-kg", "Kagane", "kg-manga"),
        // No code knows this source: any installed Paperback source records.
        action("ck", "188", 188, "uuid-ck", "Chikari", "mato-seihei-no-slave"),
      ],
      { recordRead, pushProgress },
    );

    expect(result).toEqual({ successfulItems: ["nato", "xc", "kg", "ck"], failedItems: [] });
    expect(recordRead.mock.calls).toEqual([
      [
        "uuid-nato",
        expect.objectContaining({
          provider: "manganato",
          chapterKey: "manganato:chapter-12",
          sourceMangaId: "a-couple-of-cuckoos",
        }),
      ],
      [
        "uuid-xc",
        expect.objectContaining({
          provider: "xcomic",
          chapterKey: "xcomic:7945217c",
          sourceMangaId: "rg2zpm",
        }),
      ],
      ["uuid-kg", expect.objectContaining({ provider: "kagane", chapterKey: "kagane:kg-ch-4" })],
      [
        "uuid-ck",
        expect.objectContaining({
          provider: "chikari",
          chapterKey: "chikari:188",
          sourceMangaId: "mato-seihei-no-slave",
        }),
      ],
    ]);
    expect(pushProgress.mock.calls.map(([sourceManga, num]) => [sourceManga.mangaId, num])).toEqual(
      [
        ["uuid-nato", 12],
        ["uuid-xc", 30],
        ["uuid-kg", 4],
        ["uuid-ck", 188],
      ],
    );
  });

  it("rejects an empty chapter source instead of treating it as MangaDex", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    const result = await processReadActions([action("bad", "chapter", 1, "anilist:1", "")], {
      recordRead,
      pushProgress,
    });

    expect(result).toEqual({ successfulItems: [], failedItems: ["bad"] });
    expect(recordRead).not.toHaveBeenCalled();
    expect(pushProgress).not.toHaveBeenCalled();
  });

  it("queues a 429'd progress push durably and retries it on the next run", async () => {
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    let rateLimited = true;

    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>(
      async (_sourceManga: SourceManga, _chapterNum: number) => {
        if (rateLimited) {
          throw new Error("AniList error: Too Many Requests.");
        }

        return true;
      },
    );

    const result = await processReadActions([action("a", "c5", 5, "anilist:1")], {
      recordRead,
      pushProgress,
    });

    // The read itself still succeeded and the failed push is queued.
    // Only the fresh attempt fired: the same-tick flush skips just-attempted
    // entries, so the retry waits for the next run.
    expect(result.successfulItems).toEqual(["a"]);
    expect(result.failedItems).toEqual([]);
    expect(pushProgress).toHaveBeenCalledTimes(1);

    const queued = readStoredObject(PENDING_PROGRESS_KEY_SAFE);

    expect(queued["anilist:1"]).toMatchObject({ chapterNum: 5 });

    // Next run (possibly after a restart): the queued push is retried first.
    rateLimited = false;
    const retried = await processReadActions([], { recordRead, pushProgress });
    expect(retried.successfulItems).toEqual([]);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(5);
    expect(applicationState.get(PENDING_PROGRESS_KEY_SAFE)).toBe("{}");
  });

  it("drops a queued push after five retries AniList refused, counting no other failure", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      // Written before retries were counted: no attempts field.
      JSON.stringify({ "anilist:1": { sourceManga: manga("anilist:1"), chapterNum: 9, at: 1 } }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const outage = new AniListUnavailableError({ reason: "server", message: "AniList HTTP 503" });
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockRejectedValue(outage);

    for (let run = 0; run < 6; run += 1) {
      await processReadActions([], { recordRead, pushProgress });
    }

    // Nor do six runs in which the Manifold lookup before the push fails.
    pushProgress.mockReset().mockRejectedValue(new Error("Manifold API request failed"));

    for (let run = 0; run < 6; run += 1) {
      await processReadActions([], { recordRead, pushProgress });
    }

    // Twelve failures that say nothing about the push: it stays queued, uncounted.
    expect(readStoredObject(PENDING_PROGRESS_KEY_SAFE)["anilist:1"]).toEqual({
      sourceManga: manga("anilist:1"),
      chapterNum: 9,
      at: 1,
    });

    pushProgress
      .mockReset()
      .mockRejectedValue(new ProgressPushRefused({ message: "AniList error: Not Found." }));

    for (let run = 0; run < 4; run += 1) {
      await processReadActions([], { recordRead, pushProgress });
    }

    expect(readStoredObject(PENDING_PROGRESS_KEY_SAFE)["anilist:1"]).toMatchObject({
      chapterNum: 9,
      attempts: 4,
    });

    await processReadActions([], { recordRead, pushProgress });
    await processReadActions([], { recordRead, pushProgress });

    // The fifth refusal dropped it, so the sixth run had nothing to send.
    expect(applicationState.get(PENDING_PROGRESS_KEY_SAFE)).toBe("{}");
    expect(pushProgress).toHaveBeenCalledTimes(5);
  });

  it("leaves a newer read queued when the retry it replaced is refused", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:1": { sourceManga: manga("anilist:1"), chapterNum: 9, at: 1, attempts: 4 },
      }),
    );

    const newer = { sourceManga: manga("anilist:1"), chapterNum: 10, at: 2, attempts: 0 };
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());

    // Chapter 10 is queued while the push of chapter 9 is in flight.
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockImplementation(() => {
      applicationState.set(PENDING_PROGRESS_KEY_SAFE, JSON.stringify({ "anilist:1": newer }));

      return Promise.reject(new ProgressPushRefused({ message: "AniList error: Not Found." }));
    });

    await processReadActions([], { recordRead, pushProgress });

    // The fifth refusal belonged to chapter 9, which is no longer queued.
    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(readStoredObject(PENDING_PROGRESS_KEY_SAFE)["anilist:1"]).toEqual(newer);
  });

  it("drops a queued progress push when the retry permanently has no target", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:1": {
          sourceManga: manga("anilist:1"),
          chapterNum: 9,
          at: 1,
        },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(false);

    await processReadActions([], { recordRead, pushProgress });

    expect(pushProgress).toHaveBeenCalledOnce();
    expect(applicationState.get(PENDING_PROGRESS_KEY_SAFE)).toBe("{}");
  });

  it("keeps the queued chapter across a restart and coalesces to the max", async () => {
    // Simulate state written by a previous device session (restart).
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:1": {
          sourceManga: manga("anilist:1"),
          chapterNum: 9,
          at: 1,
        },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    await processReadActions([], { recordRead, pushProgress });

    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(9);
    expect(applicationState.get(PENDING_PROGRESS_KEY_SAFE)).toBe("{}");
  });

  it("a higher fresh chapter supersedes and acknowledges the queued retry", async () => {
    applicationState.set(
      PENDING_PROGRESS_KEY_SAFE,
      JSON.stringify({
        "anilist:1": {
          sourceManga: manga("anilist:1"),
          chapterNum: 9,
          at: 1,
        },
      }),
    );
    const recordRead = vi.fn<ReadQueueDeps["recordRead"]>().mockResolvedValue(recorded());
    const pushProgress = vi.fn<ReadQueueDeps["pushProgress"]>().mockResolvedValue(true);

    await processReadActions([action("a", "c12", 12, "anilist:1")], { recordRead, pushProgress });

    // The fresh max (12) is pushed; the queued 9 needs no separate retry.
    expect(pushProgress).toHaveBeenCalledTimes(1);
    expect(pushProgress.mock.calls[0]?.[1]).toBe(12);
    expect(applicationState.get(PENDING_PROGRESS_KEY_SAFE)).toBe("{}");
  });
});
