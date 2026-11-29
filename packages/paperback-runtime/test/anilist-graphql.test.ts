/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalJson:off */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { isFiniteNumber, isJsonObject } from "@manifold/json";
import type { JsonObject, JsonValue } from "@manifold/json";

const decodeObject = (value: JsonValue): JsonObject | undefined =>
  isJsonObject(value) ? value : undefined;

type ViewerData = { readonly Viewer: { readonly id: number } };

const decodeViewer = (value: JsonValue): ViewerData | undefined => {
  if (!isJsonObject(value) || !isJsonObject(value.Viewer)) {
    return undefined;
  }

  const id = value.Viewer.id;

  return isFiniteNumber(id) ? { Viewer: { id } } : undefined;
};

interface ResponseLike {
  status: number;
  headers: Record<string, string>;
}

interface ScheduledRequestLike {
  body?: string;
}

interface ApplicationHarness {
  sleep: (seconds: number) => Promise<void>;
  arrayBufferToUTF8String: (buffer: ArrayBuffer) => string;
  scheduleRequest: (request: ScheduledRequestLike) => Promise<[ResponseLike, ArrayBuffer]>;
}

const jsonResponse = (payload: JsonValue): ArrayBuffer =>
  new Uint8Array(new TextEncoder().encode(JSON.stringify(payload))).buffer;

const makeHarness = () => {
  const sleeps: number[] = [];
  let inFlight = 0;
  let overlapped = false;
  const requests: Array<{ body: string }> = [];

  const install = (
    respond: (index: number) => {
      status: number;
      headers?: Record<string, string>;
      body?: JsonValue;
    },
  ) => {
    let index = 0;
    Object.assign(globalThis, {
      Application: {
        sleep: async (seconds: number): Promise<void> => {
          sleeps.push(seconds);
        },
        arrayBufferToUTF8String: (buffer: ArrayBuffer): string => new TextDecoder().decode(buffer),
        scheduleRequest: async (
          request: ScheduledRequestLike,
        ): Promise<[ResponseLike, ArrayBuffer]> => {
          const callIndex = index++;

          if (inFlight > 0) {
            overlapped = true;
          }

          inFlight += 1;
          requests.push({ body: request.body ?? "" });

          try {
            await Promise.resolve();
            const outcome = respond(callIndex);

            return [
              { status: outcome.status, headers: outcome.headers ?? {} },
              jsonResponse(outcome.body ?? { data: {} }),
            ];
          } finally {
            inFlight -= 1;
          }
        },
      } satisfies ApplicationHarness,
    });

    return () => index;
  };

  // The device client wraps the fake Application above; the shared module supplies queries and errors.
  const loadModule = async () => ({
    ...(await import("../src/anilist-graphql.js")),
    ...(await import("../src/anilist-device.js")),
  });

  return { sleeps, requests, overlappedRef: () => overlapped, install, loadModule };
};

describe("aniListRequest throttling", () => {
  let harness: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    vi.resetModules();
    harness = makeHarness();
  });

  afterEach(() => {
    Object.assign(globalThis, { Application: undefined });
    vi.restoreAllMocks();
  });

  it("serializes concurrent requests instead of firing them together", async () => {
    const getCallCount = harness.install(() => ({
      status: 200,
      body: { data: { Viewer: { id: 1, name: "x" } } },
    }));

    const { aniListRequest, viewerQuery } = await harness.loadModule();

    const results = await Promise.all([
      aniListRequest("t", viewerQuery, {}, decodeObject),
      aniListRequest("t", viewerQuery, {}, decodeObject),
      aniListRequest("t", viewerQuery, {}, decodeObject),
    ]);

    expect(results).toHaveLength(3);
    expect(getCallCount()).toBe(3);
    expect(harness.overlappedRef()).toBe(false);
    // Two queued callers had to wait out the minimum spacing.
    expect(harness.sleeps.filter((seconds) => seconds >= 2)).toHaveLength(2);
  });

  it("honours retry-after on a 429, cools down, and retries successfully", async () => {
    let calls = 0;

    const getCallCount = harness.install(() => {
      calls += 1;

      if (calls === 1) {
        const body: JsonValue = { errors: [{ message: "Too Many Requests.", status: 429 }] };

        return { status: 429, headers: { "Retry-After": "38" }, body };
      }

      const body: JsonValue = { data: { Viewer: { id: 7, name: "y" } } };

      return { status: 200, body };
    });

    const { aniListRequest, viewerQuery } = await harness.loadModule();

    const result = await aniListRequest("t", viewerQuery, {}, decodeViewer);

    expect(result.Viewer.id).toBe(7);
    expect(getCallCount()).toBe(2);
    expect(harness.sleeps.some((seconds) => seconds >= 38)).toBe(true);
  });

  it("gives up when AniList keeps answering 429", async () => {
    const getCallCount = harness.install(() => ({
      status: 429,
      headers: { "retry-after": "5" },
      body: { errors: [{ message: "Too Many Requests." }] },
    }));

    const { aniListRequest, viewerQuery } = await harness.loadModule();

    await expect(aniListRequest("t", viewerQuery, {}, decodeObject)).rejects.toThrow(/rate limit/i);
    // First attempt + three backoff retries.
    expect(getCallCount()).toBe(4);
  });

  it("keeps the shared cooldown from the final 429 after giving up", async () => {
    let calls = 0;

    harness.install(() => {
      calls += 1;

      if (calls > 4) {
        const body: JsonValue = { data: { Viewer: { id: 7, name: "y" } } };

        return { status: 200, body };
      }

      const body: JsonValue = { errors: [{ message: "Too Many Requests." }] };

      return { status: 429, headers: { "retry-after": calls === 4 ? "90" : "5" }, body };
    });

    const { aniListRequest, viewerQuery } = await harness.loadModule();

    await expect(aniListRequest("t", viewerQuery, {}, decodeObject)).rejects.toThrow(/rate limit/i);
    await aniListRequest("t", viewerQuery, {}, decodeViewer);

    // The request after the give-up waits out the retry-after of the last 429.
    expect(harness.sleeps.some((seconds) => seconds >= 90)).toBe(true);
  });

  it.each([401, 403])("maps HTTP %s GraphQL responses to auth errors", async (status) => {
    const { aniListRequest, viewerQuery, AniListUnauthorizedError } = await harness.loadModule();

    harness.install(() => ({ status, body: { errors: [{ message: "Invalid token" }] } }));
    await expect(aniListRequest("t", viewerQuery, {}, decodeObject)).rejects.toBeInstanceOf(
      AniListUnauthorizedError,
    );
  });

  it("maps AniList's HTTP 400 invalid-token answer to an auth error", async () => {
    const { saveAniListStatus, AniListUnauthorizedError } = await harness.loadModule();

    harness.install(() => ({
      status: 400,
      body: { data: null, errors: [{ message: "Invalid token", status: 400 }] },
    }));
    await expect(saveAniListStatus("t", "42", "reading")).rejects.toBeInstanceOf(
      AniListUnauthorizedError,
    );
  });

  it("keeps auth and availability failures distinguishable through the client methods", async () => {
    const { saveAniListStatus, AniListUnauthorizedError, AniListUnavailableError } =
      await harness.loadModule();

    harness.install(() => ({ status: 401, body: { errors: [{ message: "Unauthorized." }] } }));
    await expect(saveAniListStatus("t", "42", "reading")).rejects.toBeInstanceOf(
      AniListUnauthorizedError,
    );

    harness.install(() => ({
      status: 502,
      body: { errors: [{ message: "Internal Server Error", status: 502 }] },
    }));
    await expect(saveAniListStatus("t", "42", "reading")).rejects.toEqual(
      new AniListUnavailableError({
        reason: "server",
        message: "AniList request failed with HTTP 502",
      }),
    );

    harness.install(() => {
      // SAFETY: replays the offline bridge rejection shape (message-less object)
      throw {};
    });

    const offline = saveAniListStatus("t", "42", "reading");

    await expect(offline).rejects.toBeInstanceOf(AniListUnavailableError);
    await expect(offline).rejects.toMatchObject({
      reason: "transport",
      message: "AniList request failed: network request failed",
    });

    harness.install(() => ({
      status: 429,
      headers: { "retry-after": "5" },
      body: { errors: [{ message: "Too Many Requests." }] },
    }));
    await expect(saveAniListStatus("t", "42", "reading")).rejects.toEqual(
      new AniListUnavailableError({
        reason: "rate_limited",
        message: "AniList kept rate limiting after repeated backoff",
      }),
    );
  });

  it("does not report a rejected operation as an auth or availability failure", async () => {
    const { saveAniListStatus, isAniListServiceFailure, AniListUnauthorizedError } =
      await harness.loadModule();

    harness.install(() => ({
      status: 404,
      body: { data: null, errors: [{ message: "Not Found.", status: 404 }] },
    }));

    const rejected = await saveAniListStatus("t", "42", "reading").then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(rejected).toMatchObject({ message: "AniList error: Not Found." });
    expect(isAniListServiceFailure(rejected)).toBe(false);
    expect(isAniListServiceFailure(new AniListUnauthorizedError())).toBe(true);
  });

  it("keeps mapping non-auth GraphQL errors as before", async () => {
    const { aniListRequest, viewerQuery } = await harness.loadModule();

    harness.install(() => ({ status: 200, body: { errors: [{ message: "Not Found" }] } }));
    await expect(aniListRequest("t", viewerQuery, {}, decodeObject)).rejects.toThrow(
      "AniList error: Not Found",
    );
  });

  it("rejects a successful response that fails the supplied data decoder", async () => {
    harness.install(() => ({
      status: 200,
      body: { data: { Viewer: { id: "not-a-number" } } },
    }));
    const { aniListRequest, viewerQuery } = await harness.loadModule();

    await expect(aniListRequest("t", viewerQuery, {}, decodeViewer)).rejects.toThrow(
      "data failed validation",
    );
  });
});

describe("AniList field dates", () => {
  let harness: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    vi.resetModules();
    harness = makeHarness();
  });

  afterEach(() => {
    Object.assign(globalThis, { Application: undefined });
    vi.restoreAllMocks();
  });

  it.each(["2024-02-30", "prefix-2024-02-20", "2024-13-01"])(
    "rejects invalid date %s instead of clearing the AniList field",
    async (startedAt) => {
      const getCallCount = harness.install(() => ({ status: 200 }));
      const { saveAniListFields } = await harness.loadModule();

      await expect(saveAniListFields("t", "42", { startedAt })).rejects.toThrow(
        /Invalid AniList date/,
      );
      expect(getCallCount()).toBe(0);
    },
  );

  it("distinguishes a valid date from an explicit clear", async () => {
    harness.install(() => ({
      status: 200,
      body: {
        data: {
          SaveMediaListEntry: { id: 10, completedAt: { year: null, month: null, day: null } },
        },
      },
    }));
    const { saveAniListFields } = await harness.loadModule();

    await saveAniListFields("t", "42", { startedAt: "2024-02-29" });
    await saveAniListFields("t", "42", { completedAt: null });

    expect(harness.requests[0]?.body).toContain('"startedAt":{"year":2024,"month":2,"day":29}');
    expect(harness.requests[1]?.body).toContain(
      '"completedAt":{"year":null,"month":null,"day":null}',
    );
  });

  it("clears score, notes, dates and volumes with values AniList applies, never null", async () => {
    harness.install(() => ({
      status: 200,
      body: {
        data: {
          SaveMediaListEntry: {
            id: 10,
            score: 0,
            notes: null,
            startedAt: { year: null, month: null, day: null },
            completedAt: { year: null, month: null, day: null },
            progressVolumes: 0,
          },
        },
      },
    }));
    const { saveAniListFields } = await harness.loadModule();

    await saveAniListFields("t", "42", {
      score: null,
      notes: null,
      startedAt: null,
      completedAt: null,
      volumeProgress: null,
    });

    expect(JSON.parse(harness.requests[0]?.body ?? "{}")).toMatchObject({
      variables: {
        mediaId: 42,
        score: 0,
        notes: "",
        startedAt: { year: null, month: null, day: null },
        completedAt: { year: null, month: null, day: null },
        progressVolumes: 0,
      },
    });
  });

  it("reports a clear as not applied when AniList still returns the old value", async () => {
    harness.install(() => ({
      status: 200,
      body: {
        data: {
          SaveMediaListEntry: {
            id: 10,
            score: 0,
            notes: "still here",
            startedAt: { year: 2024, month: 2, day: 29 },
          },
        },
      },
    }));
    const { saveAniListFields } = await harness.loadModule();

    await expect(
      saveAniListFields("t", "42", { score: null, notes: null, startedAt: null }),
    ).rejects.toThrow("AniList did not clear notes, startedAt");
  });

  it("rejects clearing the status instead of reporting an ignored null as applied", async () => {
    const getCallCount = harness.install(() => ({ status: 200 }));
    const { saveAniListFields, saveAniListStatus } = await harness.loadModule();

    await expect(saveAniListStatus("t", "42", null)).rejects.toThrow(
      "AniList cannot clear a list status",
    );
    await expect(saveAniListFields("t", "42", { status: null, score: 80 })).rejects.toThrow(
      "AniList cannot clear a list status",
    );
    expect(getCallCount()).toBe(0);
  });

  it("rejects non-canonical AniList ids instead of mutating a numeric prefix", async () => {
    const getCallCount = harness.install(() => ({ status: 200 }));
    const { saveAniListFields } = await harness.loadModule();

    await expect(saveAniListFields("t", "42-not-the-id", { notes: "unsafe" })).rejects.toThrow(
      "Invalid AniList manga id",
    );
    expect(getCallCount()).toBe(0);
  });

  it("returns the MAL cross-link and all title variants from the status mutation", async () => {
    const count = harness.install(() => ({
      status: 200,
      body: {
        data: {
          SaveMediaListEntry: {
            id: 10,
            media: {
              idMal: 7,
              title: { english: "Title", romaji: "Romaji", native: "日本語" },
              synonyms: ["Alias", "Title", " "],
            },
          },
        },
      },
    }));

    const { saveAniListStatus } = await harness.loadModule();
    expect(await saveAniListStatus("t", "42", "reading")).toEqual({
      mediaListEntryId: 10,
      backupIdentity: {
        anilistId: "42",
        malId: "7",
        titles: ["Title", "Romaji", "日本語", "Alias"],
      },
    });
    expect(count()).toBe(1);
    expect(harness.requests[0]?.body).toContain("idMal title { english romaji native } synonyms");
  });

  it("preserves title evidence when AniList has no MAL cross-link", async () => {
    harness.install(() => ({
      status: 200,
      body: {
        data: {
          SaveMediaListEntry: {
            id: 10,
            media: { idMal: null, title: { romaji: "Romaji", english: null }, synonyms: [] },
          },
        },
      },
    }));
    const { saveAniListStatus } = await harness.loadModule();
    expect(await saveAniListStatus("t", "42", "reading")).toEqual({
      mediaListEntryId: 10,
      backupIdentity: { anilistId: "42", titles: ["Romaji"] },
    });
  });
});
