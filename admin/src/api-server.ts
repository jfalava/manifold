/** @effect-diagnostics asyncFunction:off */
/**
 * Serves AdminApi (./api) under /admin/api, ahead of the app in server.ts, which has already
 * checked Cloudflare Access. Each endpoint runs a program from lib/.
 *
 * /admin/api/anilist/callback is not part of the API: AniList redirects the browser there with
 * the token in the URL fragment, and the app's page imports it (lib/anilist-authorize.ts).
 */
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { AdminApi, ApiFailure } from "./api";
import { analyticsSnapshotProgram, cacheSnapshotProgram } from "./lib/analytics";
import {
  ANILIST_IMPLICIT_CALLBACK_PATH,
  bindProviderProgram,
  disconnectAuthProgram,
  importAniListTokenProgram,
  libraryOverviewProgram,
  loadAuthConnectionsProgram,
  loadMangaDexLibraryProgram,
  loadMangaDexStatsProgram,
  loadOperationsProgram,
  loadRegistryEntryProgram,
  loadRegistryProgram,
  loginMangaDexProgram,
  matchMangaDexProgram,
  nukeEntryProgram,
  refreshMangaDexTitleProgram,
  retryOpProgram,
  saveListStateProgram,
  searchMalProgram,
  setMangaDexStatusProgram,
  startMalOAuthProgram,
  unlinkProviderProgram,
} from "./lib/registry";

const API_PREFIX = "/admin/api/";

/** Whether `pathname` belongs to the API rather than to the app. */
export const isApiPath = (pathname: string): boolean =>
  pathname.startsWith(API_PREFIX) && pathname !== ANILIST_IMPLICIT_CALLBACK_PATH;

/** Fail an endpoint with the upstream message. */
const relay = <A, E extends { readonly message: string }>(
  program: Effect.Effect<A, E>,
): Effect.Effect<A, ApiFailure> =>
  Effect.mapError(program, (error) => ApiFailure.make({ error: error.message }));

const RegistryHandlers = HttpApiBuilder.group(AdminApi, "registry", (handlers) =>
  handlers.handleAll({
    list: () => loadRegistryProgram,
    overview: () => relay(libraryOverviewProgram),
    entry: ({ query }) => relay(loadRegistryEntryProgram(query)),
    searchMal: ({ query }) => relay(searchMalProgram(query)),
    matchMangaDex: ({ payload }) => relay(matchMangaDexProgram(payload)),
    saveListState: ({ payload }) => relay(saveListStateProgram(payload)),
    bind: ({ payload }) => relay(bindProviderProgram(payload)),
    unlink: ({ payload }) => relay(unlinkProviderProgram(payload)),
    nuke: ({ payload }) => relay(nukeEntryProgram(payload)),
  }),
);

const OperationsHandlers = HttpApiBuilder.group(AdminApi, "operations", (handlers) =>
  handlers.handleAll({
    list: () => relay(loadOperationsProgram),
    retry: ({ payload }) => relay(retryOpProgram(payload)),
  }),
);

const MangaDexHandlers = HttpApiBuilder.group(AdminApi, "mangadex", (handlers) =>
  handlers.handleAll({
    library: ({ query }) => relay(loadMangaDexLibraryProgram(query)),
    stats: ({ payload }) => relay(loadMangaDexStatsProgram(payload)),
    setStatus: ({ payload }) => relay(setMangaDexStatusProgram(payload)),
    check: () => relay(loadMangaDexLibraryProgram({ refresh: true })),
    refreshTitle: ({ payload }) => relay(refreshMangaDexTitleProgram(payload)),
  }),
);

const AuthHandlers = HttpApiBuilder.group(AdminApi, "auth", (handlers) =>
  handlers.handleAll({
    list: () => relay(loadAuthConnectionsProgram),
    loginMangaDex: () => relay(loginMangaDexProgram),
    startMal: () => relay(startMalOAuthProgram),
    importAniList: ({ payload }) => relay(importAniListTokenProgram(payload)),
    disconnect: ({ payload }) => relay(disconnectAuthProgram(payload)),
  }),
);

const AnalyticsHandlers = HttpApiBuilder.group(AdminApi, "analytics", (handlers) =>
  handlers.handleAll({
    workers: () => relay(analyticsSnapshotProgram),
    cache: () => relay(cacheSnapshotProgram),
  }),
);

const { handler } = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(AdminApi).pipe(
    Layer.provide([
      RegistryHandlers,
      OperationsHandlers,
      MangaDexHandlers,
      AuthHandlers,
      AnalyticsHandlers,
    ]),
    Layer.provide(HttpServer.layerServices),
  ),
  { disableLogger: true },
);

/** A failure in the endpoints' own shape, so the client reads every refusal the same way. */
const failureResponse = (status: number, error: string): Response =>
  Response.json(ApiFailure.make({ error }), { status });

/** Messages for the framework's own failures, which come empty or as plain text. */
const FRAMEWORK_FAILURES: ReadonlyMap<number, string> = new Map([
  [400, "Invalid request"],
  [404, "Not found"],
  [405, "Method not allowed"],
  [415, "Expected application/json"],
  [500, "Unable to complete the admin request"],
]);

/**
 * Refuses a write the admin's own pages did not send: Access lets any signed-in browser through,
 * so without this another site could post to the API with the user's Access cookie. HttpApi
 * itself refuses the bodies a cross-site form can send (text, urlencoded, multipart) with 415,
 * since every payload here is JSON.
 */
const refuseWrite = (request: Request): Response | null =>
  request.method !== "GET" &&
  request.method !== "HEAD" &&
  request.headers.get("origin") !== new URL(request.url).origin
    ? failureResponse(403, "Cross-origin writes are not allowed")
    : null;

/** Answer one /admin/api request (see `isApiPath`). Responses are never cached. */
export const handleApi = async (request: Request): Promise<Response> => {
  const refused = refuseWrite(request);
  const answered = refused ?? (await handler(request));
  const response =
    answered.status >= 400 && answered.headers.get("content-type") !== "application/json"
      ? failureResponse(
          answered.status,
          FRAMEWORK_FAILURES.get(answered.status) ?? `HTTP ${answered.status}`,
        )
      : answered;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");

  return new Response(response.body, { status: response.status, headers });
};
