/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics nodeBuiltinImport:off */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { isFiniteNumber, isJsonObject, isString, manifoldUserAgent } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import { toJsonText, parseJsonText } from "@manifold/json/text";
import {
  createMangaDexPasswordGrant,
  createMangaDexRefreshGrant,
  MANGADEX_TOKEN_ENDPOINT,
} from "@manifold/mangadex";
import type { MangaDexPersonalClientCredentials } from "@manifold/mangadex";
import { Effect, Option } from "effect";
import {
  cliError,
  epochMillisNow,
  fromPromise,
  jsonFromResponseEffect,
  runHost,
} from "@/effect-kit";
import type { CliEffectError, FetchFn } from "@/effect-kit";

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

const decodeTokenResponse = (value: JsonValue): TokenResponse | undefined => {
  if (!isJsonObject(value) || !isString(value.access_token) || value.access_token.length === 0) {
    return undefined;
  }

  const refreshToken = value.refresh_token;
  const expiresIn = value.expires_in;

  if (
    (refreshToken !== undefined && refreshToken !== null && !isString(refreshToken)) ||
    (expiresIn !== undefined && !isFiniteNumber(expiresIn))
  ) {
    return undefined;
  }

  return {
    access_token: value.access_token,
    ...(isString(refreshToken) && { refresh_token: refreshToken }),
    ...(isFiniteNumber(expiresIn) && { expires_in: expiresIn }),
  };
};

export interface MangaDexTokenManagerOptions {
  readonly credentials: MangaDexPersonalClientCredentials;
  readonly fetcher?: FetchFn;
  /**
   * When set, tokens are persisted here and reused across runs: a stored
   * refresh token avoids re-minting password grants, which is what trips
   * MangaDex auth rate limits.
   */
  readonly cachePath?: string;
}

const EXPIRY_MARGIN_MS = 60_000;

interface PersistedTokens {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
}

const loadPersistedTokensEffect = (cachePath: string | undefined): Effect.Effect<PersistedTokens> =>
  Effect.gen(function* () {
    if (!cachePath) {
      return {};
    }

    const outcome = yield* fromPromise(async () => {
      const raw = parseJsonText(await readFile(cachePath, "utf8"));

      if (!isJsonObject(raw)) {
        return {};
      }

      return {
        accessToken: isString(raw.accessToken) ? raw.accessToken : undefined,
        refreshToken: isString(raw.refreshToken) ? raw.refreshToken : undefined,
        expiresAt: isFiniteNumber(raw.expiresAt) ? raw.expiresAt : undefined,
      } satisfies PersistedTokens;
    }).pipe(Effect.option);

    if (Option.isNone(outcome)) {
      return {};
    }

    return outcome.value;
  });

/**
 * Acquires and refreshes a MangaDex personal-client access token via the
 * password grant. Tokens are held in module scope per instance so a single
 * migration run reuses one session; pass cachePath to reuse them across runs.
 */
export const createMangaDexTokenManager = (options: MangaDexTokenManagerOptions) => {
  const fetcher = options.fetcher ?? fetch;
  let accessToken: string | undefined;
  let refreshToken: string | undefined;
  let expiresAt = 0;
  let cacheLoaded = false;

  const persistTokensEffect = (): Effect.Effect<void, CliEffectError> =>
    Effect.gen(function* () {
      const { cachePath } = options;

      if (!cachePath) {
        return;
      }

      const payload: PersistedTokens = { accessToken, refreshToken, expiresAt };
      yield* fromPromise(async () => {
        await mkdir(dirname(cachePath), { recursive: true, mode: 0o700 });
        await writeFile(cachePath, toJsonText(payload), { mode: 0o600 });
        // The mode above applies only when the file is created.
        await chmod(cachePath, 0o600);
      }).pipe(
        Effect.mapError((cause) => cliError(`MangaDex token cache write failed: ${cause.message}`)),
      );
    });

  const requestTokenEffect = (
    grant: URLSearchParams,
    label: string,
  ): Effect.Effect<void, CliEffectError> =>
    Effect.gen(function* () {
      const response = yield* fromPromise(() =>
        fetcher(MANGADEX_TOKEN_ENDPOINT, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "user-agent": manifoldUserAgent("cli"),
          },
          body: grant.toString(),
          signal: AbortSignal.timeout(30_000),
        }),
      ).pipe(Effect.mapError((cause) => cliError(`MangaDex ${label} failed: ${cause.message}`)));

      if (!response.ok) {
        const detail = yield* fromPromise(() => response.text()).pipe(
          Effect.orElseSucceed(() => ""),
        );

        return yield* cliError(
          `MangaDex ${label} failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
        );
      }

      const raw = yield* jsonFromResponseEffect(response, `mangadex.${label}`);
      const body = decodeTokenResponse(raw);

      if (!body) {
        return yield* cliError(`MangaDex ${label} returned no access_token`);
      }

      accessToken = body.access_token;
      refreshToken = body.refresh_token ?? refreshToken;
      expiresAt =
        epochMillisNow() +
        (Number.isFinite(body.expires_in) ? Number(body.expires_in) : 900) * 1000 -
        EXPIRY_MARGIN_MS;
      yield* persistTokensEffect();
    });

  const currentEffect = (): Effect.Effect<string, CliEffectError> =>
    Effect.gen(function* () {
      if (accessToken && epochMillisNow() < expiresAt) {
        return accessToken;
      }

      // Read the cache once: after invalidate() it still holds the token that was rejected.
      if (!cacheLoaded && options.cachePath) {
        cacheLoaded = true;
        const stored = yield* loadPersistedTokensEffect(options.cachePath);
        accessToken = stored.accessToken;
        refreshToken = stored.refreshToken;
        expiresAt = stored.expiresAt ?? 0;

        if (accessToken && epochMillisNow() < expiresAt) {
          return accessToken;
        }
      }

      if (refreshToken) {
        const refreshed = yield* requestTokenEffect(
          createMangaDexRefreshGrant(options.credentials, refreshToken),
          "refresh grant",
        ).pipe(
          Effect.map(() => true as const),
          Effect.orElseSucceed(() => false as const),
        );

        if (refreshed) {
          if (accessToken) {
            return accessToken;
          }

          return yield* cliError("MangaDex refresh grant returned no access token");
        }

        // Fall through to a fresh password grant.
        refreshToken = undefined;
      }

      yield* requestTokenEffect(createMangaDexPasswordGrant(options.credentials), "password grant");

      if (!accessToken) {
        return yield* cliError("MangaDex password grant returned no access token");
      }

      return accessToken;
    });

  return {
    /** Returns a cached token, refreshing or re-authenticating when needed. */
    current: (): Promise<string> => runHost(currentEffect()),
    /** Drops the access token: the next call refreshes it, or signs in again without a refresh token. */
    invalidate: (): void => {
      accessToken = undefined;
      expiresAt = 0;
    },
  };
};

export type MangaDexTokenManager = ReturnType<typeof createMangaDexTokenManager>;
