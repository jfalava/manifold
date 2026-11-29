/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalDate:off */
/** @effect-diagnostics globalJson:off */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentRating, Form } from "@paperback/types";
import type { Request as PaperbackRequest, TrackedMangaChapterReadAction } from "@paperback/types";
import { isJsonObject, isString } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import { MANIFOLD_API_TOKEN_KEY, ANILIST_SESSION_KEY } from "@manifold/paperback-runtime";

// Type only: the module itself is imported after the test stubs its globals.
import type { ManifoldTrackerSource as ManifoldTrackerSourceClass } from "../src/MANIFOLD/main";

let ManifoldTrackerSource: typeof ManifoldTrackerSourceClass;

const entry = {
  id: "a998f88c-1a5d-46a8-81b7-a3ac92021598",
  provider: "mal",
  providerId: "77",
  title: "Example",
  createdAt: 1,
  updatedAt: 2,
  providers: [{ provider: "mal", externalId: "77", updatedAt: 2 }],
};

const canonical = {
  id: "mal:77",
  provider: "mal",
  providerId: "77",
  title: "Example",
  aliases: ["Alias"],
  score: 0.8,
  externalIds: { mal: "77" },
  metadata: { coverUrl: "https://example.test/mal.jpg", description: "MAL details" },
};

const hasNotesCallback = (
  form: Form,
): form is Form & { notesChanged(value: string): Promise<void> } =>
  "notesChanged" in form && typeof form.notesChanged === "function";

const hasVolumeCallback = (
  form: Form,
): form is Form & { volumeChanged(value: string): Promise<void> } =>
  "volumeChanged" in form && typeof form.volumeChanged === "function";

const hasStatusCallback = (
  form: Form,
): form is Form & { statusSelected(values: string[]): Promise<void> } =>
  "statusSelected" in form && typeof form.statusSelected === "function";

const parseJsonObject = (value: PaperbackRequest["body"]): Record<string, JsonValue> => {
  if (!isString(value)) {
    throw new Error("Expected a JSON request body");
  }

  const parsed: unknown = JSON.parse(value);

  if (!isJsonObject(parsed)) {
    throw new Error("Expected a JSON object request body");
  }

  return parsed;
};

describe("Paperback canonical fallback", () => {
  const requests: PaperbackRequest[] = [];
  const state = new Map<string, string>();
  let hasAniList = false;
  let registrySearch = false;
  let bareDetails = false;
  let loggedIn = true;
  let formReloads = 0;

  beforeEach(async () => {
    requests.length = 0;
    state.clear();
    hasAniList = false;
    registrySearch = false;
    bareDetails = false;
    loggedIn = true;
    formReloads = 0;
    vi.spyOn(Form.prototype, "reloadForm").mockImplementation(() => {
      formReloads += 1;
    });
    vi.stubGlobal("Application", {
      getSecureState: (key: string) =>
        key === MANIFOLD_API_TOKEN_KEY
          ? loggedIn
            ? "api-token"
            : undefined
          : key === ANILIST_SESSION_KEY && hasAniList
            ? "anilist-token"
            : undefined,
      getState: (key: string) => state.get(key),
      setState: (value: string, key: string) => state.set(key, value),
      Selector: (_target: never, key: string) => key,
      sleep: async () => undefined,
      arrayBufferToUTF8String: (buffer: ArrayBuffer) => new TextDecoder().decode(buffer),
      scheduleRequest: async (request: PaperbackRequest) => {
        requests.push(request);
        const url = new URL(request.url);
        let status = 200;
        let body: JsonValue;

        const stored = {
          ...entry,
          providers: [
            ...entry.providers,
            ...(hasAniList ? [{ provider: "anilist", externalId: "42", updatedAt: 2 }] : []),
          ],
        };

        if (url.hostname === "graphql.anilist.co") {
          status = 403;
          body = { errors: [{ message: "Blocked", status: 403 }] };
        } else if (url.pathname.endsWith("/canonical/search")) {
          body = {
            query: "Example",
            results: [canonical],
            providers: [
              { provider: "anilist", results: [], error: { message: "Blocked", status: 403 } },
              { provider: "mal", results: [canonical] },
            ],
          };
        } else if (url.pathname.endsWith("/registry/search")) {
          body = { entries: registrySearch ? [stored] : [] };
        } else if (url.pathname.endsWith("/registry/ingest")) {
          body = stored;
        } else if (url.pathname.endsWith("/canonical/mal/77")) {
          body = canonical;
        } else if (url.pathname.endsWith("/read")) {
          body = { entryId: entry.id, chapterKey: "mangadex:chapter", readAt: 0, version: 1 };
        } else if (url.pathname.endsWith(`/entries/${entry.id}/canonical`)) {
          body = bareDetails
            ? { id: entry.id, provider: "mal", providerId: "77", title: "Example", aliases: [] }
            : { ...canonical, id: entry.id };
        } else if (url.pathname.endsWith(`/entries/${entry.id}`)) {
          body = stored;
        } else if (url.pathname.endsWith("/list-state")) {
          body =
            request.method === "GET"
              ? { state: { entryId: entry.id, status: "reading", updatedAt: 2 } }
              : { entryId: entry.id, updatedAt: 3, ...parseJsonObject(request.body) };
        } else if (url.hostname === "api.mangadex.org") {
          body = { data: [] };
        } else if (url.pathname.endsWith("/ops")) {
          body = { ops: [] };
        } else {
          status = 503;
          body = { error: "Other provider unavailable" };
        }

        return [{ status, headers: {} }, new TextEncoder().encode(JSON.stringify(body)).buffer];
      },
    });
    ({ ManifoldTrackerSource } = await import("../src/MANIFOLD/main"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses auto search, labels MAL, and ingests the selected candidate with its own ID", async () => {
    const tracker = new ManifoldTrackerSource();
    const result = await tracker.getSearchResults({ title: "Example" }, undefined, undefined);
    expect(result.items).toContainEqual(
      expect.objectContaining({
        mangaId: "provider-candidate:mal:77",
        subtitle: "MyAnimeList · Alias",
      }),
    );
    expect(requests.some((request) => request.url.includes("provider=auto"))).toBe(true);
    const details = await tracker.getMangaDetails("provider-candidate:mal:77");
    expect(details).toMatchObject({
      mangaId: entry.id,
      mangaInfo: {
        primaryTitle: "Example",
        synopsis: "MAL details",
        thumbnailUrl: "https://example.test/mal.jpg",
      },
    });
    expect(details.mangaInfo.additionalInfo?.["AniList ID"]).toBeUndefined();
    expect(
      parseJsonObject(requests.find((request) => request.url.endsWith("/registry/ingest"))?.body),
    ).toEqual({ provider: "mal", providerId: "77", title: "Example", links: [] });
    expect(requests.some((request) => request.url.includes("graphql.anilist.co"))).toBe(false);
  });

  it("hydrates a MAL candidate after reopening without the search cache", async () => {
    const details = await new ManifoldTrackerSource().getMangaDetails("provider-candidate:mal:77");
    expect(details.mangaId).toBe(entry.id);
    expect(requests.some((request) => request.url.endsWith("/canonical/mal/77"))).toBe(true);
  });

  it("deduplicates an already-linked MAL search result against the registry", async () => {
    registrySearch = true;

    const result = await new ManifoldTrackerSource().getSearchResults(
      { title: "Example" },
      undefined,
      undefined,
    );

    expect(result.items).toEqual([
      expect.objectContaining({ mangaId: entry.id, imageUrl: "https://example.test/mal.jpg" }),
    ]);
  });

  it("does not cache degraded registry-only metadata across recovery", async () => {
    const tracker = new ManifoldTrackerSource();
    bareDetails = true;
    expect((await tracker.getMangaDetails(entry.id)).mangaInfo.synopsis).toBe("");
    bareDetails = false;
    expect((await tracker.getMangaDetails(entry.id)).mangaInfo.synopsis).toBe("MAL details");
  });

  it.each([false, true])(
    "saves fields locally with AniList linked=%s even during a 403",
    async (linked) => {
      hasAniList = linked;
      const tracker = new ManifoldTrackerSource();
      const details = await tracker.getMangaDetails(entry.id);
      const form = await tracker.getMangaProgressManagementForm(details);

      // Exercise the public form callback, not the private state implementation.
      if (!hasNotesCallback(form)) {
        throw new Error("Missing notes callback");
      }

      await form.notesChanged("Local notes");
      await form.formDidSubmit?.();

      const save = requests.find(
        (request) => request.method === "POST" && request.url.endsWith("/list-state"),
      );

      expect(parseJsonObject(save?.body)).toEqual({
        notes: "Local notes",
        origin: "device",
        appliedRemotely: false,
      });
    },
  );

  it("saves status locally when AniList rejects the write", async () => {
    hasAniList = true;
    const tracker = new ManifoldTrackerSource();

    const form = await tracker.getMangaProgressManagementForm(
      await tracker.getMangaDetails(entry.id),
    );

    if (!hasStatusCallback(form)) {
      throw new Error("Missing status callback");
    }

    await form.statusSelected(["completed"]);

    const save = requests.find(
      (request) => request.method === "POST" && request.url.endsWith("/list-state"),
    );

    expect(parseJsonObject(save?.body)).toEqual({
      status: "completed",
      origin: "device",
      appliedRemotely: false,
    });
  });

  it.each(["1.5", "-2"])("rejects the volume progress %s without saving it", async (volume) => {
    const tracker = new ManifoldTrackerSource();

    const form = await tracker.getMangaProgressManagementForm(
      await tracker.getMangaDetails(entry.id),
    );

    if (!hasVolumeCallback(form)) {
      throw new Error("Missing volume callback");
    }

    await form.volumeChanged(volume);
    await form.formDidSubmit?.();

    expect(
      requests.some((request) => request.method === "POST" && request.url.endsWith("/list-state")),
    ).toBe(false);

    const rows = form.getSections().flatMap((section) => section.items);

    expect(rows.find((row) => row.id === "manifold-tracker-status-error")).toMatchObject({
      value: "volumeProgress must be a whole number, 0 or more",
    });
  });

  it("saves a whole volume number", async () => {
    const tracker = new ManifoldTrackerSource();

    const form = await tracker.getMangaProgressManagementForm(
      await tracker.getMangaDetails(entry.id),
    );

    if (!hasVolumeCallback(form)) {
      throw new Error("Missing volume callback");
    }

    await form.volumeChanged("3");
    await form.formDidSubmit?.();

    const save = requests.find(
      (request) => request.method === "POST" && request.url.endsWith("/list-state"),
    );

    expect(parseJsonObject(save?.body)).toEqual({
      volumeProgress: 3,
      origin: "device",
      appliedRemotely: false,
    });
  });

  it("shows an unknown status instead of rejecting when logged out", async () => {
    loggedIn = false;

    const form = await new ManifoldTrackerSource().getMangaProgressManagementForm({
      mangaId: entry.id,
      mangaInfo: {
        thumbnailUrl: "",
        synopsis: "",
        primaryTitle: "Example",
        secondaryTitles: [],
        contentRating: ContentRating.EVERYONE,
      },
    });

    await vi.waitFor(() => {
      expect(formReloads).toBe(1);
    });

    const rows = form.getSections().flatMap((section) => section.items);

    expect(rows.find((row) => row.id === "manifold-tracker-status-current")).toMatchObject({
      value: "Unknown",
    });
  });

  it("stops pushing AniList progress for the rest of a read batch once AniList rejects the token", async () => {
    hasAniList = true;

    const read = (id: string, anilistId: string): TrackedMangaChapterReadAction => ({
      id,
      chapterId: `chapter-${id}`,
      chapterSourceId: "MangaDex",
      chapterMangaId: "manga-id",
      chapterNum: 5,
      creationDate: new Date(0),
      errorCount: 0,
      sourceManga: {
        mangaId: `entry-${id}`,
        mangaInfo: {
          thumbnailUrl: "",
          synopsis: "",
          primaryTitle: id,
          secondaryTitles: [],
          contentRating: ContentRating.EVERYONE,
          additionalInfo: { "AniList ID": anilistId },
        },
      },
    });

    const result = await new ManifoldTrackerSource().processChapterReadActionQueue([
      read("a", "42"),
      read("b", "43"),
    ]);

    expect(result).toEqual({ successfulItems: ["a", "b"], failedItems: [] });
    // AniList answers 403 here: the second push would be refused the same way.
    expect(requests.filter((request) => request.url.includes("graphql.anilist.co"))).toHaveLength(
      1,
    );
    expect(Object.keys(parseJsonObject(state.get("manifold.pending-progress")))).toEqual([
      "entry-a",
      "entry-b",
    ]);
  });
});
