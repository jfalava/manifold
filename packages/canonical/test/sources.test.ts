/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalJson:off */
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { isJsonValue, requestHref, requestInitText } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import { CanonicalSourceError } from "../src/index";
import type { CanonicalSearchSource } from "../src/index";
import { createAniListSource, createMyAnimeListSource, parseAniListDate } from "../src/sources";

const jsonResponse = (body: JsonValue, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

// getByIdMal is optional on the interface; the AniList source always has it.
const lookupByMalId = (source: CanonicalSearchSource, idMal: string) =>
  source.getByIdMal?.(idMal) ??
  Effect.fail(new CanonicalSourceError({ provider: "anilist", message: "no MAL lookup" }));

describe("AniList canonical source", () => {
  it("searches manga and normalizes stable ids, aliases, metadata, and external links", async () => {
    let requestBody: JsonValue | undefined;

    const source = createAniListSource({
      fetcher: async (_input, init) => {
        const bodyText = requestInitText(init);

        if (bodyText !== undefined) {
          const parsed: unknown = JSON.parse(bodyText);
          requestBody = isJsonValue(parsed) ? parsed : undefined;
        }

        return jsonResponse({
          data: {
            Page: {
              media: [
                {
                  id: 123,
                  idMal: 456,
                  title: {
                    romaji: "One Piece",
                    english: "One Piece",
                    native: "ワンピース",
                    userPreferred: "One Piece",
                  },
                  synonyms: ["OP"],
                  description: "A pirate adventure.",
                  startDate: { year: 1997, month: 7, day: 22 },
                  chapters: 1170,
                  volumes: 110,
                  status: "RELEASING",
                  averageScore: 88,
                  coverImage: { large: "https://example.test/cover.jpg" },
                  externalLinks: [
                    {
                      site: "MangaDex",
                      url: "https://mangadex.org/title/01234567-89ab-cdef-0123-456789abcdef",
                    },
                  ],
                },
              ],
            },
          },
        });
      },
    });

    const results = await Effect.runPromise(source.search("One Piece", { limit: 5 }));
    const result = results[0];

    expect(requestBody).toMatchObject({ variables: { search: "One Piece", page: 1, perPage: 5 } });
    expect(result).toMatchObject({
      id: "anilist:123",
      provider: "anilist",
      providerId: "123",
      title: "One Piece",
      externalIds: { anilist: "123", mal: "456", mangadex: "01234567-89ab-cdef-0123-456789abcdef" },
      score: 0.88,
      metadata: {
        chapters: 1170,
        volumes: 110,
        startDate: "1997-07-22",
        coverUrl: "https://example.test/cover.jpg",
      },
    });
    expect(result?.aliases).toEqual(["One Piece", "ワンピース", "OP"]);
  });

  it("maps a single manga lookup to the same canonical shape", async () => {
    const source = createAniListSource({
      fetcher: async () =>
        jsonResponse({
          data: {
            Media: {
              id: 42,
              title: { romaji: "Example" },
              synonyms: [],
            },
          },
        }),
    });

    const result = await Effect.runPromise(source.getById("42"));
    expect(result?.id).toBe("anilist:42");
    expect(result?.externalIds).toEqual({ anilist: "42" });
  });

  it.each(["12abc", "1e3", "0x10", "-5", "0", "9999999999"])(
    "rejects the junk id %s instead of looking up a numeric prefix",
    async (id) => {
      let requests = 0;

      const source = createAniListSource({
        fetcher: async () => {
          requests += 1;

          return jsonResponse({ data: { Media: { id: 12, title: { romaji: "Wrong" } } } });
        },
      });

      const byId = await Effect.runPromise(Effect.flip(source.getById(id)));
      const byIdMal = await Effect.runPromise(Effect.flip(lookupByMalId(source, id)));

      expect(byId).toBeInstanceOf(CanonicalSourceError);
      expect(byId.message).toBe(`Invalid AniList manga id: ${id}`);
      expect(byIdMal.message).toBe(`Invalid MyAnimeList manga id: ${id}`);
      expect(requests).toBe(0);
    },
  );

  it("answers undefined when AniList has no manga with that id", async () => {
    const source = createAniListSource({
      fetcher: async () =>
        jsonResponse(
          { data: { Media: null }, errors: [{ message: "Not Found.", status: 404 }] },
          404,
        ),
    });

    expect(await Effect.runPromise(source.getById("999999"))).toBeUndefined();
    expect(await Effect.runPromise(lookupByMalId(source, "999999"))).toBeUndefined();
  });

  it("still fails a lookup AniList could not answer", async () => {
    const source = createAniListSource({
      fetcher: async () => jsonResponse({ errors: [{ message: "Internal Server Error" }] }, 500),
    });

    const error = await Effect.runPromise(Effect.flip(source.getById("42")));

    expect(error.status).toBe(500);
  });

  it("keeps partial AniList dates positional", async () => {
    const source = createAniListSource({
      fetcher: async () =>
        jsonResponse({
          data: {
            Media: {
              id: 42,
              title: { romaji: "Example" },
              synonyms: [],
              startDate: { year: 2020, month: null, day: 5 },
              endDate: { year: 2021, month: 3, day: null },
            },
          },
        }),
    });

    const result = await Effect.runPromise(source.getById("42"));
    expect(result?.metadata?.startDate).toBe("2020");
    expect(result?.metadata?.endDate).toBe("2021-03");
  });

  it("includes upstream diagnostics when AniList rejects a request", async () => {
    const source = createAniListSource({
      fetcher: async () =>
        jsonResponse(
          {
            errors: [{ message: "You have been manually blocked", status: 403 }],
          },
          403,
        ),
    });

    const error: unknown = await Effect.runPromise(source.search("One")).then(
      () => {
        throw new Error("expected AniList search to reject");
      },
      (error_: unknown) => error_,
    );

    expect(error).toBeInstanceOf(CanonicalSourceError);
    expect(error).toMatchObject({ provider: "anilist", status: 403 });
    const message = error instanceof CanonicalSourceError ? error.message : "";
    expect(message).toContain("You have been manually blocked");
  });
});

describe("MyAnimeList canonical source", () => {
  it.each(["ab", " 漫画 ", "𠮷𠮷"])(
    "rejects short Unicode search %s without a request",
    async (query) => {
      let calls = 0;

      const source = createMyAnimeListSource({
        clientId: "client",
        fetcher: async () => {
          calls += 1;

          return jsonResponse({ data: [] });
        },
      });

      await expect(Effect.runPromise(source.search(query))).rejects.toMatchObject({
        provider: "mal",
        status: 400,
        message: "MyAnimeList search requires at least 3 characters",
      });
      expect(calls).toBe(0);
    },
  );

  it("accepts three Unicode characters", async () => {
    let href = "";

    const source = createMyAnimeListSource({
      clientId: "client",
      fetcher: async (input) => {
        href = requestHref(input);

        return jsonResponse({ data: [] });
      },
    });

    await expect(Effect.runPromise(source.search(" 漫画家 "))).resolves.toEqual([]);
    expect(new URL(href).searchParams.get("q")).toBe("漫画家");
  });

  it.each([
    [
      "I Got Caught Up In a Hero Summons, but the Other World was at Peace!",
      "I Got Caught Up In a Hero Summons, but the Other World was at Pe",
    ],
    ["𠮷".repeat(70), "𠮷".repeat(64)],
    [`${"a".repeat(63)} tail`, "a".repeat(63)],
  ])("caps the MAL query at 64 characters: %s", async (query, expected) => {
    let href = "";

    const source = createMyAnimeListSource({
      clientId: "client",
      fetcher: async (input) => {
        href = requestHref(input);

        return jsonResponse({ data: [] });
      },
    });

    await Effect.runPromise(source.search(query));
    expect(new URL(href).searchParams.get("q")).toBe(expected);
  });

  it("uses the client id header and normalizes REST search results", async () => {
    let requestUrl: URL | undefined;
    let requestHeaders: Headers | undefined;

    const source = createMyAnimeListSource({
      clientId: "mal-client",
      fetcher: async (input, init) => {
        requestUrl = new URL(requestHref(input));
        requestHeaders = new Headers(init?.headers);

        return jsonResponse({
          data: [
            {
              node: {
                id: 77,
                title: "Example Manga",
                alternative_titles: {
                  en: "Example Manga",
                  ja: "例の漫画",
                  synonyms: ["Example"],
                },
                synopsis: "An example.",
                num_chapters: 10,
                num_volumes: 2,
                start_date: "2020-01-02",
                status: "finished",
                mean: 8.5,
                main_picture: { medium: "https://example.test/mal.jpg" },
              },
            },
          ],
        });
      },
    });

    const results = await Effect.runPromise(source.search("Example", { limit: 7 }));
    expect(requestUrl?.searchParams.get("q")).toBe("Example");
    expect(requestUrl?.searchParams.get("limit")).toBe("7");
    expect(requestHeaders?.get("X-MAL-CLIENT-ID")).toBe("mal-client");
    expect(results[0]).toMatchObject({
      id: "mal:77",
      title: "Example Manga",
      externalIds: { mal: "77" },
      score: 0.85,
      metadata: {
        chapters: 10,
        volumes: 2,
        startDate: "2020-01-02",
      },
    });
  });

  it("fails clearly when the client id is not configured", async () => {
    const source = createMyAnimeListSource({ clientId: "not-configured" });

    const error: unknown = await Effect.runPromise(source.search("Example")).catch(
      (error_: unknown) => error_,
    );

    expect(error).toBeInstanceOf(CanonicalSourceError);
    expect(error).toMatchObject({
      provider: "mal",
      message: "MyAnimeList client id is not configured",
    });
  });
});

describe("parseAniListDate", () => {
  it("accepts real calendar dates, including leap days", () => {
    expect(parseAniListDate("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseAniListDate("2000-02-29")).toEqual({ year: 2000, month: 2, day: 29 });
  });

  it("rejects impossible dates and other formats", () => {
    expect(parseAniListDate("2024-02-30")).toBeUndefined();
    expect(parseAniListDate("1900-02-29")).toBeUndefined();
    expect(parseAniListDate("2023-04-31")).toBeUndefined();
    expect(parseAniListDate("0000-01-01")).toBeUndefined();
    expect(parseAniListDate("2024-2-01")).toBeUndefined();
  });
});
