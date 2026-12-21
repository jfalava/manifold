import { Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import type { RegistryListEntry } from "@manifold/contract";
import {
  decodeResponse,
  CanonicalIdentity,
  ListState,
  OpsListResponse,
  OpsSummaryResponse,
  RegistryEntriesResponse,
  RegistryListResponse,
  SyncOp,
  UpdatedCountResponse,
} from "@manifold/contract";
import { errorMessage, isJsonObject, isJsonValue, manifoldUserAgent } from "@manifold/json";
import type { JsonValue } from "@manifold/json";

import { fetchAniListMangaEntries } from "@/anilist";
import type { AniListEntry } from "@/anilist";
import { drainAniListOpsPassEffect } from "@/anilist-drain";
import type { DrainApiClient, DrainPassSummary, PendingAniListOp } from "@/anilist-drain";
import { resolveAniListToken } from "@/login/anilist";
import {
  DEFAULT_API_ORIGIN,
  loadManifoldSession,
  normalizeOrigin,
  refreshManifoldSession,
} from "@/login/manifold";
import type { ManifoldSession } from "@/login/manifold";
import { resolveValue } from "@/env-resolve";
import {
  abortFrame,
  closeFrame,
  createProgress,
  frameDetail,
  openFrame,
  ui,
  writeOutput,
} from "@/ui";
import {
  cliError,
  decodeJsonOption,
  epochMillisNow,
  fromPromise,
  jsonBodyString,
  platformFetch,
  runHost,
  sleep,
} from "@/effect-kit";
import type { CliEffectError } from "@/effect-kit";

const ANILIST_TO_REGISTRY = {
  CURRENT: "reading",
  PLANNING: "plan_to_read",
  PAUSED: "on_hold",
  DROPPED: "dropped",
  COMPLETED: "completed",
  REPEATING: "re_reading",
} as const;

type AniListRegistryStatus = keyof typeof ANILIST_TO_REGISTRY;

const isAniListRegistryStatus = (status: string): status is AniListRegistryStatus =>
  Object.hasOwn(ANILIST_TO_REGISTRY, status);

const registryStatusFor = (anilistStatus: string): string =>
  isAniListRegistryStatus(anilistStatus)
    ? ANILIST_TO_REGISTRY[anilistStatus]
    : anilistStatus.toLowerCase();

const mappedRegistryStatus = (
  anilistStatus: string,
): (typeof ANILIST_TO_REGISTRY)[AniListRegistryStatus] | undefined =>
  isAniListRegistryStatus(anilistStatus) ? ANILIST_TO_REGISTRY[anilistStatus] : undefined;

export interface ApiConfig {
  readonly origin: string;
  token: string;
  refreshToken?: string;
  accessExpiresAt?: number;
  /** The token refresh in progress. Calls in flight share it: a refresh token works once. */
  refreshing?: Promise<void> | undefined;
}

const apiConfigEffect = (
  originFlag: Option.Option<string>,
  tokenFlag: Option.Option<string>,
): Effect.Effect<ApiConfig, CliEffectError> =>
  Effect.gen(function* () {
    const token = resolveValue(tokenFlag, "MANIFOLD_TOKEN");

    const origin = normalizeOrigin(
      resolveValue(originFlag, "MANIFOLD_API_ORIGIN") ?? DEFAULT_API_ORIGIN,
    );

    if (token) {
      return { origin, token };
    }

    const session = yield* fromPromise(() => loadManifoldSession());

    if (!session) {
      return yield* cliError(
        "Manifold session missing or saved by an older CLI: run login manifold or set MANIFOLD_TOKEN",
      );
    }

    // A .env in the working directory can set MANIFOLD_API_ORIGIN, so the saved
    // tokens go only to the origin that issued them.
    if (session.origin !== origin) {
      return yield* cliError(
        `The saved Manifold session was issued by ${session.origin} and is not sent to ${origin}. ` +
          "Check --api-origin and MANIFOLD_API_ORIGIN, or run login manifold for that origin.",
      );
    }

    return {
      origin,
      token: session.accessToken,
      refreshToken: session.refreshToken,
      accessExpiresAt: session.expiresAt,
    };
  });

/** `--api-origin`/`--api-token` for commands that check the backup connection before writing. */
export const backupCheckApiFlags = {
  apiOrigin: Flag.String("api-origin").pipe(
    Flag.optional,
    Flag.withDescription(
      "Personal API origin for the backup-connection check. Falls back to MANIFOLD_API_ORIGIN.",
    ),
  ),
  apiToken: Flag.String("api-token").pipe(
    Flag.optional,
    Flag.withDescription(
      "Personal API token for the backup-connection check. Falls back to MANIFOLD_TOKEN.",
    ),
  ),
};

export const apiConfig = (
  originFlag: Option.Option<string>,
  tokenFlag: Option.Option<string>,
): Promise<ApiConfig> => runHost(apiConfigEffect(originFlag, tokenFlag));

const apiCallEffect = <A>(
  config: ApiConfig,
  path: string,
  method: string,
  body: JsonValue | undefined,
  schema: Schema.ConstraintDecoder<A>,
  signal?: AbortSignal,
): Effect.Effect<A, CliEffectError> =>
  Effect.gen(function* () {
    const request = (token: string) =>
      Effect.gen(function* () {
        const response = yield* fromPromise(() =>
          platformFetch(`${config.origin}${path}`, {
            method,
            // A stalled connection must fail instead of hanging a long sweep or
            // the drain service. Two minutes leaves room for the slowest routes.
            signal: signal ?? AbortSignal.timeout(120_000),
            headers: {
              accept: "application/json",
              authorization: `Bearer ${token}`,
              "user-agent": manifoldUserAgent("cli"),
              ...(!(body === undefined) && { "content-type": "application/json" }),
            },
            ...(!(body === undefined) && { body: jsonBodyString(body) }),
          }),
        );

        const text = yield* fromPromise(() => response.text());

        const parsed =
          text.length > 0
            ? Option.getOrUndefined(decodeJsonOption(Schema.fromJsonString(Schema.Unknown), text))
            : undefined;

        const raw: JsonValue | undefined =
          parsed !== undefined && isJsonValue(parsed) ? parsed : text.length > 0 ? text : undefined;

        return { response, raw };
      });

    const refresh = (refreshToken: string) =>
      Effect.gen(function* () {
        const snapshot: ManifoldSession = {
          origin: config.origin,
          accessToken: config.token,
          refreshToken,
          expiresAt: config.accessExpiresAt ?? 0,
        };

        // Another CLI process can rotate the single-use refresh token during a long sweep.
        const stored = yield* fromPromise(() => loadManifoldSession());

        const session =
          stored &&
          stored.origin === snapshot.origin &&
          stored.refreshToken !== snapshot.refreshToken
            ? stored
            : snapshot;

        if (session !== snapshot && session.expiresAt > epochMillisNow() + 30_000) {
          return session;
        }

        return yield* fromPromise(() => refreshManifoldSession(session)).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              // Cover rotation between the storage read and refresh, without retrying a used token.
              const latest = yield* fromPromise(() => loadManifoldSession()).pipe(
                Effect.orElseSucceed(() => undefined),
              );

              if (
                latest &&
                latest.origin === session.origin &&
                latest.refreshToken !== session.refreshToken &&
                latest.expiresAt > epochMillisNow() + 30_000
              ) {
                return latest;
              }

              return yield* error;
            }),
          ),
        );
      });

    const renewToken = (refreshToken: string) =>
      fromPromise(() => {
        config.refreshing ??= runHost(
          refresh(refreshToken).pipe(
            Effect.map((refreshed) => {
              config.token = refreshed.accessToken;
              config.refreshToken = refreshed.refreshToken;
              config.accessExpiresAt = refreshed.expiresAt;
            }),
          ),
        ).finally(() => {
          config.refreshing = undefined;
        });

        return config.refreshing;
      });

    if (
      config.refreshToken &&
      config.accessExpiresAt !== undefined &&
      config.accessExpiresAt <= epochMillisNow() + 30_000
    ) {
      yield* renewToken(config.refreshToken);
    }

    const sentToken = config.token;
    let result = yield* request(sentToken);

    if (result.response.status === 401 && config.refreshToken) {
      // Another call may have renewed the token while this one was in flight.
      if (config.token === sentToken) {
        yield* renewToken(config.refreshToken);
      }

      result = yield* request(config.token);
    }

    const { response, raw } = result;

    if (!response.ok) {
      const message =
        isJsonObject(raw) && raw.error !== undefined
          ? errorMessage(raw.error)
          : `HTTP ${response.status}`;

      return yield* cliError(message);
    }

    if (raw !== undefined && !isJsonValue(raw)) {
      return yield* cliError(`Personal API response is not JSON (${path})`);
    }

    const decoded: JsonValue = raw === undefined ? null : raw;

    return yield* Effect.try({
      try: () => decodeResponse(schema, decoded, path),
      catch: (cause) => cliError(errorMessage(cause)),
    });
  });

export const apiCall = <A>(
  config: ApiConfig,
  path: string,
  method: string,
  body: JsonValue | undefined,
  schema: Schema.ConstraintDecoder<A>,
): Promise<A> => runHost(apiCallEffect(config, path, method, body, schema));

/** Registry list row (compat alias for contract RegistryListEntry). */
export type RegistryRow = RegistryListEntry;

const registryByAnilistIdEffect = (
  config: ApiConfig,
): Effect.Effect<Map<string, RegistryRow>, CliEffectError> =>
  Effect.gen(function* () {
    const all = yield* listRegistryRowsEffect(config);
    const map = new Map<string, RegistryRow>();

    for (const row of all) {
      const link = row.providers.find((provider) => provider.provider === "anilist");

      if (link) {
        map.set(link.externalId, row);
      }
    }

    return map;
  });

export const registryByAnilistId = (config: ApiConfig): Promise<Map<string, RegistryRow>> =>
  runHost(registryByAnilistIdEffect(config));

const listRegistryRowsEffect = (
  config: ApiConfig,
): Effect.Effect<readonly RegistryRow[], CliEffectError> =>
  Effect.gen(function* () {
    const pageSize = 5000;
    let offset = 0;
    let page: readonly RegistryRow[];
    const all: RegistryRow[] = [];

    do {
      const body = yield* apiCallEffect(
        config,
        `/v1/registry?limit=${pageSize}&offset=${offset}`,
        "GET",
        undefined,
        RegistryListResponse,
        AbortSignal.timeout(30_000),
      ).pipe(
        Effect.mapError((error) => cliError(`Registry page at offset ${offset}: ${error.message}`)),
      );

      page = body.entries;
      all.push(...page);
      offset += page.length;
    } while (page.length === pageSize);

    return all;
  });

export const listRegistryRows = (config: ApiConfig): Promise<readonly RegistryRow[]> =>
  runHost(listRegistryRowsEffect(config));

export const getRegistryCanonical = (
  config: ApiConfig,
  entryId: string,
): Promise<Schema.Schema.Type<typeof CanonicalIdentity>> =>
  runHost(
    apiCallEffect(
      config,
      `/v1/entries/${encodeURIComponent(entryId)}/canonical`,
      "GET",
      undefined,
      CanonicalIdentity,
      AbortSignal.timeout(20_000),
    ).pipe(
      Effect.mapError((error) => cliError(`Canonical metadata for ${entryId}: ${error.message}`)),
    ),
  );

const anilistTokenFlag = Flag.String("anilist-token").pipe(
  Flag.optional,
  Flag.withDescription(
    "AniList access token override. Prefer login anilist (keychain) or MANIFOLD_ANILIST_TOKEN.",
  ),
);

const apiOriginFlag = Flag.String("api-origin").pipe(
  Flag.optional,
  Flag.withDescription(`Personal API origin (default ${DEFAULT_API_ORIGIN}).`),
);

const apiTokenFlag = Flag.String("api-token").pipe(
  Flag.optional,
  Flag.withDescription("Falls back to MANIFOLD_TOKEN."),
);

// ------------------------------------------------------------------
// ops — inspect and retry the op log.
// ------------------------------------------------------------------

const drainApiClient = (config: ApiConfig): DrainApiClient => ({
  pendingAniListOps: (limit = 25) =>
    runHost(
      Effect.gen(function* () {
        const body = yield* apiCallEffect(
          config,
          `/v1/ops/pending/anilist?limit=${Math.min(100, Math.max(1, Math.floor(limit)))}`,
          "GET",
          undefined,
          OpsListResponse,
        );

        return body.ops.map((op): PendingAniListOp => ({
          opId: op.opId,
          kind: op.kind,
          payload: op.payload,
          attempts: op.attempts,
        }));
      }),
    ),
  completeOps: (results) =>
    runHost(apiCallEffect(config, "/v1/ops/complete", "POST", { results }, UpdatedCountResponse)),
});

const DEFAULT_DRAIN_INTERVAL_SEC = 30;

export const opsCommand = Command.make("ops").pipe(
  Command.withDescription("Inspect the personal API op log."),
  Command.withSubcommands([
    Command.make("pending", {
      apiOrigin: apiOriginFlag,
      apiToken: apiTokenFlag,
    }).pipe(
      Command.withDescription("List pending / failed / blocked ops."),
      Command.withHandler(({ apiOrigin, apiToken }) =>
        Effect.gen(function* () {
          openFrame("ops pending");
          const config = yield* fromPromise(() => apiConfig(apiOrigin, apiToken));
          let total = 0;

          // The shelf mirror queue has no op rows; its DLQ state rides on
          // the summary endpoint.
          const [lists, { summary }] = yield* Effect.all(
            [
              Effect.forEach(
                ["pending", "failed", "blocked"] as const,
                (state) =>
                  apiCallEffect(
                    config,
                    `/v1/ops?state=${state}&limit=200`,
                    "GET",
                    undefined,
                    OpsListResponse,
                  ).pipe(Effect.map((body) => ({ state, body }))),
                { concurrency: "unbounded" },
              ),
              apiCallEffect(config, "/v1/ops/summary", "GET", undefined, OpsSummaryResponse),
            ],
            { concurrency: "unbounded" },
          );

          for (const { state, body } of lists) {
            frameDetail(`${state}: ${body.ops.length}`);

            for (const op of body.ops) {
              frameDetail(
                `  ${state.toUpperCase()} ${op.opId} ${op.kind} origin=${op.origin} attempts=${op.attempts}`,
              );

              if (op.lastError) {
                frameDetail(`    └ ${op.lastError}`);
              }
            }

            total += body.ops.length;
          }

          if (summary.shelfPending > 0 || summary.shelfBlocked > 0) {
            frameDetail(`shelf: pending=${summary.shelfPending} blocked=${summary.shelfBlocked}`);

            if (summary.shelfLastBlockedError) {
              frameDetail(`  └ ${summary.shelfLastBlockedError}`);
            }
          }

          closeFrame(`Listed ${total} ops`);
        }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
      ),
    ),
    Command.make("retry", {
      opId: Flag.String("op-id").pipe(Flag.withDescription("The op_id to reset to pending.")),
      apply: Flag.Boolean("apply").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Reset the op remotely (default: dry-run)."),
      ),
      apiOrigin: apiOriginFlag,
      apiToken: apiTokenFlag,
    }).pipe(
      Command.withDescription("Reset one op back to pending."),
      Command.withHandler(({ opId, apply, apiOrigin, apiToken }) =>
        Effect.gen(function* () {
          openFrame("ops retry");

          if (!apply) {
            closeFrame(`Dry run: would reset ${opId} to pending. Re-run with --apply.`);

            return;
          }

          const config = yield* fromPromise(() => apiConfig(apiOrigin, apiToken));
          yield* apiCallEffect(
            config,
            `/v1/ops/${encodeURIComponent(opId)}/retry`,
            "POST",
            undefined,
            SyncOp,
          );
          closeFrame(`reset to pending: ${opId}`);
        }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
      ),
    ),
    Command.make("drain-anilist", {
      once: Flag.Boolean("once").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Run a single drain pass and exit (default: loop)."),
      ),
      interval: Flag.Int("interval").pipe(
        Flag.withDefault(DEFAULT_DRAIN_INTERVAL_SEC),
        Flag.withDescription(
          `Seconds between passes when looping (default ${DEFAULT_DRAIN_INTERVAL_SEC}).`,
        ),
      ),
      limit: Flag.Int("limit").pipe(
        Flag.withDefault(25),
        Flag.withDescription("Max pending anilist:* ops per pass (default 25, max 100)."),
      ),
      anilistToken: anilistTokenFlag,
      apiOrigin: apiOriginFlag,
      apiToken: apiTokenFlag,
    }).pipe(
      Command.withDescription(
        "Drain pending anilist:* ops via local AniList GraphQL from a machine outside Cloudflare.",
      ),
      Command.withHandler(({ once, interval, limit, anilistToken, apiOrigin, apiToken }) =>
        Effect.gen(function* () {
          openFrame(once ? "ops drain-anilist (once)" : "ops drain-anilist");
          const config = yield* fromPromise(() => apiConfig(apiOrigin, apiToken));

          const token = yield* fromPromise(() =>
            resolveAniListToken(Option.getOrUndefined(anilistToken)),
          );

          if (!token) {
            return yield* cliError(
              "Missing AniList token: run login anilist, pass --anilist-token, or set MANIFOLD_ANILIST_TOKEN.",
            );
          }

          if (!Number.isFinite(interval) || interval < 1) {
            return yield* cliError("--interval must be a positive integer (seconds).");
          }

          if (!Number.isFinite(limit) || limit < 1 || limit > 100) {
            return yield* cliError("--limit must be between 1 and 100.");
          }

          const api = drainApiClient(config);
          let passes = 0;

          const progress = createProgress("Drain AniList operations", undefined, {
            announceNonTTY: false,
          });

          return yield* Effect.gen(function* () {
            const onePass = (): Effect.Effect<DrainPassSummary, CliEffectError> =>
              Effect.gen(function* () {
                progress.detail("Fetching pending AniList operations");
                const summary = yield* drainAniListOpsPassEffect(api, token, { limit });
                passes += 1;

                if (summary.fetched === 0) {
                  const idle = `pass ${passes}: idle (no pending anilist ops)`;

                  if (once) {
                    frameDetail(idle);
                  }

                  progress.detail(`${idle} · next check in ${interval}s`);
                } else {
                  frameDetail(
                    `pass ${passes}: fetched=${summary.fetched} ok=${summary.ok} failed=${summary.failed} reported=${summary.reported}`,
                  );
                }

                return summary;
              });

            if (once) {
              const summary = yield* onePass();

              // A failed op is retried by a later pass, but this run did not
              // apply it: a script or timer must not read that as success.
              if (summary.failed > 0) {
                return yield* cliError(
                  `${summary.failed} of ${summary.fetched} AniList operations failed. Each is retried by later passes until it is blocked; see ops pending.`,
                );
              }

              closeFrame(`drain-anilist once complete (${passes} pass)`);

              return;
            }

            frameDetail(
              `looping every ${interval}s (Ctrl+C to stop). AniList stays on this host's egress IP.`,
            );

            // Long-running unit: never close the frame; journald captures stdout.
            for (;;) {
              yield* onePass().pipe(
                Effect.map(() => ({ ok: true as const })),
                Effect.catch((error) =>
                  Effect.sync(() => {
                    writeOutput(
                      `${ui.error(`pass error: ${errorMessage(error)}`)}\n`,
                      process.stderr,
                    );
                    progress.detail(`Retrying in ${interval}s`);

                    return { ok: false as const };
                  }),
                ),
              );

              yield* sleep(interval * 1000);
            }
          }).pipe(Effect.ensuring(Effect.sync(() => progress.finish())));
        }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
      ),
    ),
  ]),
);

// ------------------------------------------------------------------
// reconcile diff — AniList live list vs the registry projection.
// ------------------------------------------------------------------

export const reconcileCommand = Command.make("diff", {
  anilistToken: anilistTokenFlag,
  apiOrigin: apiOriginFlag,
  apiToken: apiTokenFlag,
}).pipe(
  Command.withDescription(
    "Compare the live AniList manga list against the registry's recorded list state. Read-only.",
  ),
  Command.withHandler(({ anilistToken, apiOrigin, apiToken }) =>
    Effect.gen(function* () {
      openFrame("reconcile diff");

      const token = yield* fromPromise(() =>
        resolveAniListToken(Option.getOrUndefined(anilistToken)),
      );

      if (!token) {
        return yield* cliError(
          "AniList token missing: run login anilist, pass --anilist-token, or set MANIFOLD_ANILIST_TOKEN",
        );
      }

      const config = yield* fromPromise(() => apiConfig(apiOrigin, apiToken));

      const [live, registry]: readonly [readonly AniListEntry[], Map<string, RegistryRow>] =
        yield* Effect.all(
          [fromPromise(() => fetchAniListMangaEntries(token)), registryByAnilistIdEffect(config)],
          { concurrency: "unbounded" },
        );

      let drift = 0;
      let missing = 0;

      for (const entry of live) {
        const status = registryStatusFor(entry.status);
        const key = String(entry.mediaId);
        const row = registry.get(key);

        if (!row) {
          missing += 1;
          frameDetail(`NOT IN REGISTRY anilist:${key} ${entry.title}`);
          continue;
        }

        if ((row.state?.status ?? "(none)") !== status) {
          drift += 1;
          frameDetail(
            `DRIFT anilist:${key} ${row.title}: anilist=${status} registry=${row.state?.status ?? "(none)"}`,
          );
        }
      }

      closeFrame(
        `compared ${live.length} AniList entries against ${registry.size} registry rows; ${drift} drifted, ${missing} unregistered`,
      );
    }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
  ),
);

// ------------------------------------------------------------------
// registry import — snapshot the live AniList list into the registry.
// ------------------------------------------------------------------

/** List-state writes in flight; each is its own entry, so their order does not matter. */
const IMPORT_CONCURRENCY = 8;

export const importCommand = Command.make("import", {
  anilistToken: anilistTokenFlag,
  apply: Flag.Boolean("apply").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Write imported rows and list state to the registry (default: dry-run)."),
  ),
  apiOrigin: apiOriginFlag,
  apiToken: apiTokenFlag,
}).pipe(
  Command.withDescription(
    "Backfill: mint registry rows for every live AniList manga entry and record its status (no ops enqueued — AniList already holds this state).",
  ),
  Command.withHandler(({ anilistToken, apply, apiOrigin, apiToken }) =>
    Effect.gen(function* () {
      openFrame("registry import");

      const token = yield* fromPromise(() =>
        resolveAniListToken(Option.getOrUndefined(anilistToken)),
      );

      if (!token) {
        return yield* cliError(
          "AniList token missing: run login anilist, pass --anilist-token, or set MANIFOLD_ANILIST_TOKEN",
        );
      }

      const live = yield* fromPromise(() => fetchAniListMangaEntries(token));
      frameDetail(`fetched ${live.length} AniList entries`);

      if (!apply) {
        const importable = live.filter((entry) => mappedRegistryStatus(entry.status) !== undefined);
        closeFrame(
          `Dry run: would import ${importable.length}/${live.length} rows. Re-run with --apply.`,
        );

        return;
      }

      const config = yield* fromPromise(() => apiConfig(apiOrigin, apiToken));

      const resolved = yield* apiCallEffect(
        config,
        "/v1/canonical/resolve-batch",
        "POST",
        live.map((entry) => ({
          provider: "anilist",
          providerId: String(entry.mediaId),
          title: entry.title,
        })),
        RegistryEntriesResponse,
      );

      const writes = live.flatMap((entry, index) => {
        const row = resolved.entries[index];
        const status = mappedRegistryStatus(entry.status);

        return row && status ? [{ entryId: row.id, status }] : [];
      });

      yield* Effect.forEach(
        writes,
        ({ entryId, status }) =>
          apiCallEffect(
            config,
            `/v1/entries/${encodeURIComponent(entryId)}/list-state`,
            "POST",
            { status, origin: "migration", appliedRemotely: true },
            ListState,
          ),
        { concurrency: IMPORT_CONCURRENCY, discard: true },
      );

      closeFrame(`registry import complete: ${writes.length}/${live.length} rows updated`);
    }).pipe(Effect.onError(() => Effect.sync(abortFrame))),
  ),
);
