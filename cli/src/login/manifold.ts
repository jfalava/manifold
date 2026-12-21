/** @effect-diagnostics nodeBuiltinImport:off */
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema } from "effect";
import { errorMessage, manifoldUserAgent } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import { toJsonText } from "@manifold/json/text";

import {
  cliError,
  epochMillisNow,
  fromPromise,
  jsonFromResponseEffect,
  platformFetch,
  runHost,
  sleep,
} from "@/effect-kit";
import type { CliEffectError } from "@/effect-kit";

export const DEFAULT_API_ORIGIN = "https://manifold.jfa.dev/api";
export const MANIFOLD_CLI_OAUTH_CLIENT_ID = "manifold-cli";
export const MANIFOLD_SESSION_SECRET = { service: "manifold", name: "manifold-session" };

export interface ManifoldSession {
  /**
   * The API origin that issued the tokens. They are only ever sent back to it,
   * so a changed MANIFOLD_API_ORIGIN or --api-origin cannot redirect them.
   */
  readonly origin: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
}

const Session = Schema.Struct({
  origin: Schema.NonEmptyString,
  accessToken: Schema.NonEmptyString,
  refreshToken: Schema.NonEmptyString,
  expiresAt: Schema.Finite,
});

const parseStoredSession = (stored: string): ManifoldSession | undefined =>
  Option.getOrUndefined(Schema.decodeOption(Schema.fromJsonString(Session))(stored));

const TokenResponse = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  expires_in: Schema.Finite,
});

const DeviceAuthorizationResponse = Schema.Struct({
  device_code: Schema.NonEmptyString,
  user_code: Schema.NonEmptyString,
  verification_uri: Schema.NonEmptyString,
  verification_uri_complete: Schema.NonEmptyString,
  expires_in: Schema.Finite,
  interval: Schema.Finite,
});

const DeviceTokenError = Schema.Struct({ error: Schema.String });

export const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

export const normalizeOrigin = (origin: string): string => origin.replace(/\/+$/, "");

export interface ManifoldDeviceAuthorization {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  /** Opens the approval page with the code filled in. */
  readonly verificationUriComplete: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

const postForm = (origin: string, path: string, params: Record<string, string>) =>
  fromPromise(() =>
    platformFetch(`${normalizeOrigin(origin)}${path}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": manifoldUserAgent("cli"),
      },
      body: new URLSearchParams({ client_id: MANIFOLD_CLI_OAUTH_CLIENT_ID, ...params }),
    }),
  );

const startManifoldDeviceLoginEffect = (
  origin: string,
): Effect.Effect<ManifoldDeviceAuthorization, CliEffectError> =>
  Effect.gen(function* () {
    const response = yield* postForm(origin, "/v1/oauth/device_authorization", {});

    if (!response.ok) {
      return yield* cliError(
        `Manifold device login failed to start: HTTP ${response.status}. Check --api-origin.`,
      );
    }

    const body = yield* jsonFromResponseEffect(response, "manifold.device_authorization").pipe(
      Effect.orElseSucceed(() => undefined),
    );

    const grant = Option.getOrUndefined(
      Schema.decodeUnknownOption(DeviceAuthorizationResponse)(body),
    );

    if (!grant) {
      return yield* cliError("Manifold returned an invalid device authorization response.");
    }

    return {
      deviceCode: grant.device_code,
      userCode: grant.user_code,
      verificationUri: grant.verification_uri,
      verificationUriComplete: grant.verification_uri_complete,
      expiresInSeconds: grant.expires_in,
      intervalSeconds: Math.max(1, grant.interval),
    };
  });

export const startManifoldDeviceLogin = (origin: string): Promise<ManifoldDeviceAuthorization> =>
  runHost(startManifoldDeviceLoginEffect(origin));

const decodeTokenResponse = (
  body: JsonValue | undefined,
  origin: string,
): ManifoldSession | undefined => {
  const tokens = Option.getOrUndefined(Schema.decodeUnknownOption(TokenResponse)(body));

  if (!tokens || tokens.expires_in <= 0) {
    return undefined;
  }

  return {
    origin: normalizeOrigin(origin),
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: epochMillisNow() + tokens.expires_in * 1000,
  };
};

/** Decodes a Manifold token-endpoint response into a session, or fails with a re-login hint. */
const decodeSessionResponseEffect = (
  response: Response,
  grant: "device" | "refresh",
  origin: string,
): Effect.Effect<ManifoldSession, CliEffectError> =>
  Effect.gen(function* () {
    if (!response.ok) {
      return yield* cliError(
        `Manifold OAuth ${grant} failed: HTTP ${response.status}. Run login manifold again.`,
      );
    }

    const body = yield* jsonFromResponseEffect(response, `manifold.${grant}`).pipe(
      Effect.orElseSucceed(() => undefined),
    );

    const session = decodeTokenResponse(body, origin);

    if (!session) {
      return yield* cliError(
        `Manifold returned an invalid OAuth ${grant} session. Run login manifold again.`,
      );
    }

    return session;
  });

/** POSTs a refresh grant to the Manifold token endpoint and decodes the returned session. */
const requestManifoldSessionEffect = (
  origin: string,
  params: Record<string, string>,
): Effect.Effect<ManifoldSession, CliEffectError> =>
  postForm(origin, "/v1/oauth/token", params).pipe(
    Effect.flatMap((response) => decodeSessionResponseEffect(response, "refresh", origin)),
  );

/**
 * RFC 8628 §3.5 polling: wait `interval` between polls, add 5 s on
 * `slow_down`, keep going on `authorization_pending` or a failed request, stop
 * on anything else.
 */
const pollManifoldDeviceSessionEffect = (
  origin: string,
  grant: ManifoldDeviceAuthorization,
): Effect.Effect<ManifoldSession, CliEffectError> =>
  Effect.gen(function* () {
    let intervalMs = grant.intervalSeconds * 1000;
    const deadline = epochMillisNow() + grant.expiresInSeconds * 1000;

    while (epochMillisNow() < deadline) {
      yield* sleep(intervalMs);

      // A dropped connection or timeout says nothing about the grant: poll again until it expires.
      const response = Option.getOrUndefined(
        yield* Effect.option(
          postForm(origin, "/v1/oauth/token", {
            grant_type: DEVICE_CODE_GRANT_TYPE,
            device_code: grant.deviceCode,
          }),
        ),
      );

      if (!response) {
        continue;
      }

      if (response.ok) {
        return yield* decodeSessionResponseEffect(response, "device", origin);
      }

      const body = yield* jsonFromResponseEffect(response, "manifold.device").pipe(
        Effect.orElseSucceed(() => undefined),
      );

      const error = Option.getOrUndefined(
        Schema.decodeUnknownOption(DeviceTokenError)(body),
      )?.error;

      if (error === "authorization_pending") {
        continue;
      }

      if (error === "slow_down") {
        intervalMs += 5000;
        continue;
      }

      if (error === "access_denied") {
        return yield* cliError("Manifold sign-in was denied in the browser.");
      }

      if (error === "expired_token") {
        break;
      }

      return yield* cliError(
        `Manifold device login failed: ${error ?? `HTTP ${response.status}`}. Run login manifold again.`,
      );
    }

    return yield* cliError("Manifold sign-in code expired. Run login manifold again.");
  });

/** Polls until the browser approves; abort the signal to cancel (Esc / Ctrl+C). */
export const pollManifoldDeviceSession = (
  origin: string,
  grant: ManifoldDeviceAuthorization,
  signal?: AbortSignal,
): Promise<ManifoldSession> =>
  Effect.runPromise(pollManifoldDeviceSessionEffect(origin, grant), signal ? { signal } : {});

/** A holder makes one token request of at most 30 s, so a longer wait means something is stuck. */
const SESSION_LOCK_WAIT_MS = 60_000;
const SESSION_LOCK_POLL_MS = 50;
const SQLITE_BUSY = 5;

const acquireSessionLock = Effect.gen(function* () {
  const directory = join(homedir(), ".manifold");
  const path = join(directory, "session.lock");
  yield* fromPromise(() => mkdir(directory, { recursive: true, mode: 0o700 }));

  const lock = yield* Effect.try({
    try: () => new DatabaseSync(path, { timeout: 0 }),
    catch: (cause) => cliError(`Cannot open ${path}: ${errorMessage(cause)}`),
  });

  const deadline = epochMillisNow() + SESSION_LOCK_WAIT_MS;

  const tryLock = Effect.try({
    try: () => {
      try {
        lock.exec("BEGIN EXCLUSIVE");

        return true;
      } catch (error) {
        if (error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY) {
          return false;
        }

        throw error;
      }
    },
    catch: (cause) => cliError(`Cannot lock ${path}: ${errorMessage(cause)}`),
  });

  return yield* Effect.gen(function* () {
    while (!(yield* tryLock)) {
      if (epochMillisNow() > deadline) {
        return yield* cliError(
          `Another manifold process has held the Manifold session lock (${path}) for over a minute.`,
        );
      }

      yield* sleep(SESSION_LOCK_POLL_MS);
    }

    return lock;
  }).pipe(Effect.onError(() => Effect.sync(() => lock.close())));
});

/**
 * Runs `effect` as the only one changing the stored session, across processes. A refresh token
 * works once, so a process that read it just before another one stored its replacement would be
 * refused. An empty SQLite file is the lock: the OS releases it even when the holder is killed.
 * Modeled in cli/models/token-refresh.tla.ts.
 */
export const withManifoldSessionLock = <A>(
  effect: Effect.Effect<A, CliEffectError>,
): Effect.Effect<A, CliEffectError> =>
  Effect.acquireUseRelease(
    acquireSessionLock,
    () => effect,
    (lock) => Effect.sync(() => lock.close()),
  );

export const saveManifoldSession = (session: ManifoldSession): Promise<void> =>
  Bun.secrets.set({ ...MANIFOLD_SESSION_SECRET, value: toJsonText(session) });

const loadManifoldSessionEffect = (): Effect.Effect<ManifoldSession | undefined, CliEffectError> =>
  Effect.gen(function* () {
    const stored = yield* fromPromise(() => Bun.secrets.get(MANIFOLD_SESSION_SECRET));

    if (!stored) {
      return undefined;
    }

    return parseStoredSession(stored);
  });

export const loadManifoldSession = (): Promise<ManifoldSession | undefined> =>
  runHost(loadManifoldSessionEffect());

const refreshManifoldSessionEffect = (
  session: ManifoldSession,
): Effect.Effect<ManifoldSession, CliEffectError> =>
  Effect.gen(function* () {
    const refreshed = yield* requestManifoldSessionEffect(session.origin, {
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    });

    yield* fromPromise(() => saveManifoldSession(refreshed));

    return refreshed;
  });

export const refreshManifoldSession = (session: ManifoldSession): Promise<ManifoldSession> =>
  runHost(refreshManifoldSessionEffect(session));
