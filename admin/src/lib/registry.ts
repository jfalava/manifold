import {
  AuthConnection as AuthConnectionSchema,
  AuthConnectionsResponse,
  AuthDisconnectedResponse,
  CanonicalSearchResponse,
  decodeResponseEffect,
  EventsListResponse,
  ListState,
  MangaDexLibraryResponse,
  MangaDexLibrarySummaryResponse,
  MangaDexMatchResult,
  MangaDexStatsResponse,
  MangaDexTitleRefresh,
  OAuthStart,
  OkResponse,
  OkWithListStateResponse,
  OpsListResponse,
  OpsSummaryResponse,
  RegistryEntry as ContractRegistryEntry,
  RegistryListEntry as RegistryListEntrySchema,
  RegistryListResponse,
  RegistrySummaryResponse,
  SyncOp,
} from "@manifold/contract";
import type {
  ResponseDecodeError,
  AuthConnection as ContractAuthConnection,
  AuthProvider as ContractAuthProvider,
  MangaDexEntryStat,
  MangaDexLibraryItem,
  MangaDexLibrarySummary as ContractMangaDexLibrarySummary,
  OpsSummary as ContractOpsSummary,
  RegistryListEntry,
  RegistrySummary as ContractRegistrySummary,
  ListEvent,
} from "@manifold/contract";
import { isJsonObject, isJsonValue, isString, manifoldUserAgent } from "@manifold/json";
import { DateTime, Effect, Option, Schema } from "effect";

import { LibraryOverview as LibraryOverviewSchema } from "../api";
import type {
  LibraryOverview,
  OperationsResult,
  RegistryEntryDetail,
  RegistryResult,
} from "../api";

import {
  AdminError,
  platformFetch,
  resolveSecret,
  toError,
  tryPromise,
  workersRuntime,
} from "./effect-host";
import type {
  BindProviderInput,
  DisconnectAuthInput,
  ImportAniListTokenInput,
  LoadMangaDexLibraryInput,
  LoadMangaDexStatsInput,
  LoadRegistryEntryInput,
  MatchMangaDexInput,
  RefreshMangaDexTitleInput,
  NukeEntryInput,
  RetryOpInput,
  SaveListStateInput,
  SearchMalInput,
  SetMangaDexStatusInput,
  UnlinkProviderInput,
} from "./registry-inputs";
import { cachedJsonProgram, invalidateCachedJsonProgram } from "./server-cache";
import type { CacheDecoder, ComputedSnapshot } from "./server-cache";

const MANIFOLD_API_ORIGIN = "https://manifold.jfa.dev/api";
const JsonString = Schema.fromJsonString(Schema.Unknown);

/**
 * Longest wait for one personal-API call. The slowest one hydrates the whole
 * MangaDex library through several upstream requests; nothing legitimate
 * takes longer, and without a limit a stalled call holds the page forever.
 */
const API_TIMEOUT_MS = 30_000;

/** The Overview page's cached summary; every mutation below makes it stale. */
const LIBRARY_OVERVIEW_CACHE_KEY = "library-overview:v2";
const invalidateLibraryOverview = invalidateCachedJsonProgram(LIBRARY_OVERVIEW_CACHE_KEY);

export type RegistryLink = RegistryListEntry["providers"][number];

export type RegistryListState = NonNullable<RegistryListEntry["state"]>;

export type RegistryEntry = RegistryListEntry;

export type SyncOpItem = SyncOp;

export type ListEventItem = ListEvent;

const call = Effect.fnUntraced(function* <A>(
  path: string,
  schema: Schema.ConstraintDecoder<A>,
  init?: { readonly method?: string; readonly body?: unknown },
): Effect.fn.Return<A, AdminError | ResponseDecodeError> {
  const { env } = yield* workersRuntime();
  const token = yield* resolveSecret(env.MANIFOLD_TOKEN);

  if (!token) {
    return yield* new AdminError({
      message: "MANIFOLD_TOKEN binding is not configured for the admin app",
    });
  }

  const origin =
    isString(env.MANIFOLD_API_ORIGIN) && env.MANIFOLD_API_ORIGIN !== ""
      ? env.MANIFOLD_API_ORIGIN
      : MANIFOLD_API_ORIGIN;

  // Prefer the SYNC_API service binding: same-zone public-hostname fetches
  // from this worker hit the edge and die with HTTP 522. The router strips
  // its /api mount before forwarding, so over the binding the path must go
  // without it; direct fetch keeps the public shape.
  const binding = env.SYNC_API;
  const url = new URL(`${origin}${path}`);

  const target = binding
    ? new URL(`${url.pathname.replace(/\/api(?=\/|$)/, "")}${url.search}`, url.origin)
    : url;

  const headers = {
    accept: "application/json",
    authorization: `Bearer ${token}`,
    "user-agent": manifoldUserAgent("admin"),
    ...(init?.body !== undefined && { "content-type": "application/json" }),
  };

  const requestInit: RequestInit = {
    method: init?.method ?? "GET",
    headers,
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  };

  if (init?.body !== undefined) {
    requestInit.body = yield* Schema.encodeEffect(JsonString)(init.body).pipe(
      Effect.mapError(toError),
    );
  }

  const response = yield* tryPromise<Response>(() =>
    binding ? binding.fetch(new Request(target, requestInit)) : platformFetch(target, requestInit),
  );

  const text = yield* tryPromise<string>(() => response.text());
  const decoded = Schema.decodeOption(JsonString)(text);

  const raw =
    text.length > 0 && Option.isSome(decoded) ? decoded.value : text.length > 0 ? text : undefined;

  if (!response.ok) {
    let message = `HTTP ${response.status}`;

    if (isJsonObject(raw) && "error" in raw) {
      message = isString(raw.error)
        ? raw.error
        : yield* Schema.encodeEffect(JsonString)(raw.error).pipe(Effect.mapError(toError));
    }

    return yield* new AdminError({ message });
  }

  if (raw !== undefined && !isJsonValue(raw)) {
    return yield* new AdminError({ message: `Personal API response is not JSON (${path})` });
  }

  const body = raw === undefined ? null : raw;

  return yield* decodeResponseEffect(schema, body, path);
});

export type LoadRegistryResult = RegistryResult;

export type LoadOperationsResult = OperationsResult;

const capture = Effect.fnUntraced(function* <A>(
  label: string,
  action: Effect.Effect<A, AdminError | ResponseDecodeError>,
): Effect.fn.Return<{ ok: true; value: A } | { ok: false; error: string }> {
  return yield* action.pipe(
    Effect.matchEffect({
      onSuccess: (value) => Effect.succeed({ ok: true, value } as const),
      onFailure: (error) =>
        Effect.logError(`[admin/registry] ${label} failed: ${error.message}`).pipe(
          Effect.as({ ok: false, error: error.message } as const),
        ),
    }),
  );
});

// /v1/registry defaults to LIMIT 500 — page through it so the admin
// always sees the whole registry.
const loadAllEntries = Effect.fnUntraced(function* (): Effect.fn.Return<
  readonly RegistryEntry[],
  AdminError | ResponseDecodeError
> {
  const pageSize = 500;
  const all: RegistryEntry[] = [];

  for (let offset = 0; ; offset += pageSize) {
    const page = yield* call(
      `/v1/registry?limit=${pageSize}&offset=${offset}`,
      RegistryListResponse,
    );

    all.push(...page.entries);

    if (page.entries.length < pageSize) {
      break;
    }
  }

  return all;
});

export const loadRegistryProgram = capture("registry", loadAllEntries()).pipe(
  Effect.map((registry): LoadRegistryResult =>
    registry.ok ? { entries: registry.value } : { entries: [], error: registry.error },
  ),
);

/**
 * Row limits of the two operations lists. The API returns the newest rows up
 * to the limit and does not say whether more exist, so the page shows a
 * notice when a list comes back full.
 */
export const OPS_LIST_LIMIT = 500;

export const EVENTS_LIST_LIMIT = 100;

export const loadOperationsProgram = Effect.fnUntraced(
  function* (): Effect.fn.Return<LoadOperationsResult> {
    const [ops, events] = yield* Effect.all(
      [
        capture("ops", call(`/v1/ops?state=error&limit=${OPS_LIST_LIMIT}`, OpsListResponse)),
        capture("events", call(`/v1/events?limit=${EVENTS_LIST_LIMIT}`, EventsListResponse)),
      ],
      { concurrency: "unbounded" },
    );

    const errors = {
      ...(!ops.ok && { ops: ops.error }),
      ...(!events.ok && { events: events.error }),
    };

    return {
      ops: ops.ok ? ops.value.ops : [],
      events: events.ok ? events.value.events : [],
      errors,
    };
  },
);

export const saveListStateProgram = ({ entryId, ...patch }: typeof SaveListStateInput.Type) =>
  call(`/v1/entries/${encodeURIComponent(entryId)}/list-state`, ListState, {
    method: "POST",
    body: { ...patch, origin: "admin" },
  }).pipe(Effect.tap(() => invalidateLibraryOverview));

/** Entry events the entry page lists, newest first. */
export const ENTRY_EVENTS_LIMIT = 100;

export const loadRegistryEntryProgram = ({ id }: typeof LoadRegistryEntryInput.Type) => {
  const entryId = encodeURIComponent(id);

  return Effect.all(
    [
      call(`/v1/entries/${entryId}/detail`, RegistryListEntrySchema),
      call(`/v1/events?entryId=${entryId}&limit=${ENTRY_EVENTS_LIMIT}`, EventsListResponse),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.map(([entry, { events }]): RegistryEntryDetail => ({ entry, events })));
};

/** MAL's search, which fails with MAL's own message when it found nothing because it failed. */
export const searchMalProgram = ({ q }: typeof SearchMalInput.Type) =>
  call(
    `/v1/canonical/search?q=${encodeURIComponent(q)}&provider=mal&limit=10`,
    CanonicalSearchResponse,
  ).pipe(
    Effect.flatMap((body) => {
      const failure = body.providers.find((provider) => provider.error !== undefined)?.error;

      return body.results.length === 0 && failure !== undefined
        ? Effect.fail(new AdminError({ message: `MAL search failed: ${failure.message}` }))
        : Effect.succeed(body.results);
    }),
  );

/**
 * The MangaDex matcher starts from the entry's AniList or MAL identity: the one it was created
 * from, or else a link.
 */
export const matchMangaDexProgram = ({ entryId }: typeof MatchMangaDexInput.Type) =>
  call(`/v1/entries/${encodeURIComponent(entryId)}`, ContractRegistryEntry).pipe(
    Effect.flatMap((entry) => {
      const linked = (provider: string) =>
        entry.providers.find((link) => link.provider === provider)?.externalId;
      const anilist = linked("anilist");
      const mal = linked("mal");
      const [identity] = [
        ...(entry.provider === "local" ? [] : [{ provider: entry.provider, id: entry.providerId }]),
        ...(anilist === undefined ? [] : [{ provider: "anilist" as const, id: anilist }]),
        ...(mal === undefined ? [] : [{ provider: "mal" as const, id: mal }]),
      ];

      if (identity === undefined) {
        return Effect.fail(
          new AdminError({
            message: "Link AniList or MAL first: the MangaDex matcher starts from one of them",
          }),
        );
      }

      return call("/v1/canonical/mangadex/resolve", MangaDexMatchResult, {
        method: "POST",
        body: {
          id: entry.id,
          provider: identity.provider,
          providerId: identity.id,
          title: entry.title,
          aliases: [],
          externalIds: {
            ...(anilist !== undefined && { anilist }),
            ...(mal !== undefined && { mal }),
          },
        },
      });
    }),
  );

/**
 * Binds an external id, refused when another entry owns it: the API would otherwise move it off
 * that entry without a word.
 */
export const bindProviderProgram = (input: typeof BindProviderInput.Type) =>
  call(`/v1/entries/${encodeURIComponent(input.entryId)}/providers`, ContractRegistryEntry, {
    method: "POST",
    body: { provider: input.provider, externalId: input.externalId, onConflict: "reject" },
  }).pipe(Effect.tap(() => invalidateLibraryOverview));

export const unlinkProviderProgram = (input: typeof UnlinkProviderInput.Type) =>
  call(
    `/v1/entries/${encodeURIComponent(input.entryId)}/unlink/${encodeURIComponent(input.provider)}`,
    ContractRegistryEntry,
    { method: "POST" },
  ).pipe(Effect.tap(() => invalidateLibraryOverview));

export const nukeEntryProgram = (input: typeof NukeEntryInput.Type) =>
  call(`/v1/entries/${encodeURIComponent(input.entryId)}/delete`, OkWithListStateResponse, {
    method: "POST",
    body: { origin: "admin" },
  }).pipe(Effect.tap(() => invalidateLibraryOverview));

export const retryOpProgram = (input: typeof RetryOpInput.Type) =>
  call(`/v1/ops/${encodeURIComponent(input.opId)}/retry`, SyncOp, { method: "POST" }).pipe(
    Effect.tap(() => invalidateLibraryOverview),
  );

export const loadMangaDexLibraryProgram = ({
  status,
  refresh,
}: typeof LoadMangaDexLibraryInput.Type) => {
  const query = new URLSearchParams([
    ...(status === undefined ? [] : [["status", status]]),
    ...(refresh === true ? [["refresh", "1"]] : []),
  ]).toString();

  return call(
    query === "" ? "/v1/mangadex/library" : `/v1/mangadex/library?${query}`,
    MangaDexLibraryResponse,
  ).pipe(
    Effect.map((body): readonly MangaDexLibraryItem[] =>
      body.library.map((item) => ({
        mangaDexId: item.mangaDexId,
        status: item.status,
        entryId: item.entryId,
        ...(item.title !== undefined && { title: item.title }),
        ...(item.coverUrl !== undefined && { coverUrl: item.coverUrl }),
        ...(item.hasRating !== undefined && { hasRating: item.hasRating }),
        ...(item.rating !== undefined && { rating: item.rating }),
        ...(item.ratingCreatedAt !== undefined && { ratingCreatedAt: item.ratingCreatedAt }),
      })),
    ),
  );
};

/** One title read again from MangaDex, its whole feed included. */
export const refreshMangaDexTitleProgram = (input: typeof RefreshMangaDexTitleInput.Type) =>
  call(`/v1/mangadex/refresh/${encodeURIComponent(input.mangaDexId)}`, MangaDexTitleRefresh, {
    method: "POST",
  });

/**
 * Reading stats for a page slice of the MangaDex library. Entries whose stats
 * are not (yet) computable are simply absent from the response.
 */
export const loadMangaDexStatsProgram = (input: typeof LoadMangaDexStatsInput.Type) => {
  // The most ids the API reads stats for in one request.
  const ids = [...new Set(input.ids)].slice(0, 100);

  return ids.length === 0
    ? Effect.succeed<Record<string, MangaDexEntryStat>>({})
    : call("/v1/mangadex/stats", MangaDexStatsResponse, {
        method: "POST",
        body: { ids },
      }).pipe(Effect.map((body): Record<string, MangaDexEntryStat> => body.stats));
};

/** Pass "unset" to clear the reading status (null on the MangaDex API). */
export const setMangaDexStatusProgram = (input: typeof SetMangaDexStatusInput.Type) =>
  call(`/v1/mangadex/status/${encodeURIComponent(input.mangaDexId)}`, OkResponse, {
    method: "POST",
    body: { status: input.status === "unset" ? null : input.status },
  }).pipe(
    Effect.tap(() => invalidateLibraryOverview),
    Effect.asVoid,
  );

// ------------------------------------------------------------------
// Dashboard overview
// ------------------------------------------------------------------

/** Providers a canonical entry can be bound to; "full coverage" = all three trackers. */
export const TRACKER_PROVIDERS = ["anilist", "mal", "mangadex"] as const;

export type RegistrySummary = ContractRegistrySummary;

export type OpsSummary = ContractOpsSummary;

export type MangaDexSummary = ContractMangaDexLibrarySummary;

export type { LibraryOverview };

const decodeLibraryOverview: CacheDecoder<LibraryOverview> = (value) => {
  const decoded = Schema.decodeUnknownOption(LibraryOverviewSchema)(value);

  return Option.isSome(decoded) ? decoded.value : undefined;
};

/**
 * Compact registry / ops / MangaDex-shelf metrics for the Overview page.
 * Hits dedicated summary endpoints so a cold dashboard never pays for full
 * MangaDex title/cover hydration or paging the entire registry over the wire.
 * Result is cached (KV + in-isolate) with stale-while-revalidate — see server-cache.ts.
 */
export const libraryOverviewProgram = cachedJsonProgram(
  LIBRARY_OVERVIEW_CACHE_KEY,
  decodeLibraryOverview,
  Effect.fnUntraced(function* (): Effect.fn.Return<ComputedSnapshot<LibraryOverview>, AdminError> {
    const [registry, ops, mangadex] = yield* Effect.all(
      [
        capture(
          "registry",
          call("/v1/registry/summary", RegistrySummaryResponse).pipe(
            Effect.map((body) => body.summary),
          ),
        ),
        capture(
          "ops",
          call("/v1/ops/summary", OpsSummaryResponse).pipe(Effect.map((body) => body.summary)),
        ),
        capture(
          "mangadex library",
          call("/v1/mangadex/library/summary", MangaDexLibrarySummaryResponse).pipe(
            Effect.map((body) => body.summary),
          ),
        ),
      ],
      { concurrency: "unbounded" },
    );

    const errors: string[] = [];

    if (!registry.ok) {
      errors.push(`registry: ${registry.error}`);
    }

    if (!ops.ok) {
      errors.push(`ops: ${ops.error}`);
    }

    if (!mangadex.ok) {
      errors.push(`mangadex library: ${mangadex.error}`);
    }

    const overview: LibraryOverview = {
      fetchedAt: DateTime.formatIso(DateTime.nowUnsafe()),
      registry: registry.ok ? registry.value : null,
      ops: ops.ok ? ops.value : null,
      mangadex: mangadex.ok ? mangadex.value : null,
      errors,
    };

    return { value: overview, cacheable: errors.length === 0 };
  }),
);

// ------------------------------------------------------------------
// Upstream auth connections (AniList / MAL / MangaDex)
// ------------------------------------------------------------------

export type AuthProvider = ContractAuthProvider;

export type AuthConnection = ContractAuthConnection;

export const AUTH_PROVIDERS = ["anilist", "mal", "mangadex"] as const;

const isAuthProvider = (value: string): value is AuthProvider => {
  for (const provider of AUTH_PROVIDERS) {
    if (provider === value) {
      return true;
    }
  }

  return false;
};

// A failed load must reach the page; an empty list would render every provider as disconnected.
export const loadAuthConnectionsProgram = call("/v1/auth", AuthConnectionsResponse);

/**
 * MangaDex password-grant bootstrap. Uses the MANGADEX_* deployment secrets
 * already bound to the sync Worker — never asks the browser for a password.
 * Mints encrypted access/refresh tokens into the personal Durable Object.
 */
export const loginMangaDexProgram = call("/v1/auth/mangadex/login", AuthConnectionSchema, {
  method: "POST",
}).pipe(Effect.tap(() => invalidateLibraryOverview));

/**
 * MAL only — authorization-code flow works from Worker egress.
 * AniList code exchange returns 403 on CF IPs; use importAniListToken instead.
 */
export const startMalOAuthProgram = call(
  `/v1/auth/mal/start?return=${encodeURIComponent("/admin/credentials")}`,
  OAuthStart,
).pipe(
  Effect.flatMap((start) =>
    isString(start.authorizationUrl) && start.authorizationUrl.length > 0
      ? Effect.succeed({ authorizationUrl: start.authorizationUrl })
      : Effect.fail(
          new AdminError({ message: "OAuth start for mal returned no authorization URL" }),
        ),
  ),
);

/**
 * Stores a browser-minted AniList access token on the personal DO.
 * Token is obtained via AniList implicit OAuth (the dedicated admin app
 * 50915) or paste; the Worker never calls AniList's token endpoint.
 */
export const importAniListTokenProgram = (input: typeof ImportAniListTokenInput.Type) => {
  const accessToken = input.accessToken.trim();

  if (!accessToken) {
    return Effect.fail(new AdminError({ message: "AniList access token is empty" }));
  }

  return call(
    "/v1/auth/anilist/token",
    AuthConnectionSchema,
    input.expiresIn !== undefined && input.expiresIn > 0
      ? { method: "POST", body: { accessToken, expiresIn: input.expiresIn } }
      : { method: "POST", body: { accessToken } },
  ).pipe(Effect.tap(() => invalidateLibraryOverview));
};

/**
 * AniList client for the admin browser implicit login: the dedicated admin
 * app 50915. Register exactly this redirect on the app (AniList matches it
 * exactly, and allows one per app):
 * https://manifold.jfa.dev/admin/api/anilist/callback
 * App assignment (memory 1067): the Worker/tracker app is 49060 (PIN
 * callback); 49218 is the CLI app (localhost callback) — neither is used
 * here. The authorize URL carries no redirect_uri — AniList uses the app's
 * registered redirect, which lands on /api/anilist/callback to import the
 * hash token.
 */
export const ANILIST_IMPLICIT_CLIENT_ID = "50915";

export const ANILIST_IMPLICIT_CALLBACK_PATH = "/admin/api/anilist/callback";

/** Same shape as tracker OAuthButtonRow (clientId + response_type=token only). */
export const anilistImplicitAuthorizeUrl = (): string =>
  `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(ANILIST_IMPLICIT_CLIENT_ID)}` +
  `&response_type=token`;

export const disconnectAuthProgram = ({ provider }: typeof DisconnectAuthInput.Type) => {
  if (!isAuthProvider(provider)) {
    return Effect.fail(new AdminError({ message: `Unknown auth provider: ${String(provider)}` }));
  }

  return call(`/v1/auth/${encodeURIComponent(provider)}`, AuthDisconnectedResponse, {
    method: "DELETE",
  }).pipe(
    Effect.tap(() => invalidateLibraryOverview),
    Effect.map((): AuthConnection => ({ provider, connected: false })),
  );
};
