/** Hono / Worker entry — platform async callbacks. */
/** @effect-diagnostics asyncFunction:off */
import { hostLogError } from "./effect-host";
import type { Schema } from "effect";
import { Data, Effect } from "effect";
import { encodeResponse } from "@manifold/contract";
import type {
  AuthConnection,
  CanonicalSearchResponse,
  ListEvent,
  ListState,
  MangaDexEntryStat,
  MangaDexFeedPage,
  MangaDexLibraryItem,
  MangaDexLibrarySummary,
  MangaDexMatchResult,
  OAuthStart,
  OpsSummary,
  ReadingProgress,
  RegistryEntry,
  RegistryBackupMetadata,
  RegistryListEntry,
  RegistrySummary,
  SyncOp,
} from "@manifold/contract";
import { errorMessage, isJsonObject, isJsonValue, isString } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import type { AuthProvider, OAuthProvider } from "./domain";
import type { DeviceAuthorizationResponse } from "./manifold-sync/device-grant";
import type { ManifoldOAuthTokenResponse } from "./manifold-sync/manifold-oauth";
import { readSecret, readSecretOptional } from "./read-secret";
import type { Env } from "./types";

/** JSON-serializable HTTP bodies Response.json accepts from these routes. */
export type JsonResponseBody =
  | JsonValue
  | AuthConnection
  | CanonicalSearchResponse
  | ListEvent
  | ListState
  | MangaDexLibraryItem
  | MangaDexMatchResult
  | MangaDexFeedPage
  | OAuthStart
  | ManifoldOAuthTokenResponse
  | DeviceAuthorizationResponse
  | ReadingProgress
  | RegistryEntry
  | RegistryBackupMetadata
  | RegistryListEntry
  | SyncOp
  | readonly AuthConnection[]
  | readonly ListEvent[]
  | readonly MangaDexLibraryItem[]
  | readonly RegistryEntry[]
  | readonly RegistryListEntry[]
  | readonly SyncOp[]
  | Record<string, MangaDexEntryStat>
  | { readonly chapters: readonly string[] }
  | { readonly connected: boolean; readonly provider: string }
  | { readonly details?: string; readonly error: string; readonly provider?: string }
  | { readonly enqueued: number }
  | { readonly entries: readonly RegistryEntry[] | readonly RegistryListEntry[] }
  | { readonly entry: RegistryEntry | null }
  | { readonly events: readonly ListEvent[] }
  | { readonly id: string; readonly name?: string }
  | { readonly library: readonly MangaDexLibraryItem[] }
  | { readonly summary: MangaDexLibrarySummary | RegistrySummary | OpsSummary }
  | {
      readonly ok: true;
      readonly build?: string;
      readonly environment?: string;
      readonly state?: ListState;
    }
  | { readonly ops: readonly SyncOp[] }
  | { readonly progress: ReadingProgress | null }
  | { readonly retried: number }
  | { readonly backup: RegistryBackupMetadata }
  | { readonly backups: readonly RegistryBackupMetadata[] }
  | { readonly restored: true; readonly backup: RegistryBackupMetadata }
  | { readonly state: ListState | null }
  | { readonly stats: Record<string, MangaDexEntryStat> }
  | { readonly updated: number };

export interface RouteContext {
  readonly request: Request;
  readonly env: Env;
  readonly url: URL;
  readonly path: readonly string[];
}

/** Union of typed errors that can appear in the effect error channel of a route handler. */
export type RouteError = HttpRequestError | ParseRequestError | Schema.SchemaError;

export type RouteEffect = Effect.Effect<Response | null, RouteError>;

export const json = (body: JsonResponseBody, status = 200): Response =>
  Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });

/**
 * Encode a domain value with an Effect Schema, then JSON-respond.
 * Encode failures throw Schema.SchemaError (caught in index → 500).
 */
export class ResponseEncodeError extends Data.TaggedError("ResponseEncodeError")<{
  readonly details: string;
}> {
  override get message() {
    return `Response encode failed: ${this.details}`;
  }
}

export const jsonEncoded = <S extends Schema.ConstraintEncoder<JsonResponseBody>>(
  schema: S,
  value: S["Type"],
  status = 200,
): Response => {
  try {
    return json(encodeResponse(schema, value), status);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    hostLogError(`[manifold/api] encode failed:${message}`);
    throw new ResponseEncodeError({ details: message });
  }
};

/** Tagged error for unparseable or non-JSON request bodies. */
export class ParseRequestError extends Data.TaggedError("ParseRequestError")<{
  readonly message: string;
}> {}

/** Tagged error wrapping failures from host-boundary async calls via tryPromise. */
export class HttpRequestError extends Data.TaggedError("HttpRequestError")<{
  readonly cause: Error;
}> {
  override get message() {
    return this.cause.message;
  }
}

export const parseJson = (request: Request): Effect.Effect<JsonValue, ParseRequestError> =>
  Effect.tryPromise({
    try: async () => {
      const raw: unknown = await request.json();

      if (!isJsonValue(raw)) {
        throw new ParseRequestError({ message: "Request body must be valid JSON" });
      }

      return raw;
    },
    catch: () => new ParseRequestError({ message: "Request body must be valid JSON" }),
  });

export const toError = (cause: unknown): Error => {
  if (cause instanceof Error) {
    return cause;
  }

  if (isJsonObject(cause) && isString(cause.message)) {
    return new Error(cause.message);
  }

  return new Error(errorMessage(cause));
};

export const tryPromise = <A>(action: () => Promise<A>): Effect.Effect<A, HttpRequestError> =>
  Effect.tryPromise({
    try: action,
    catch: (cause) => new HttpRequestError({ cause: toError(cause) }),
  });

export const attempt = <A>(
  action: () => Promise<A>,
): Effect.Effect<{ ok: true; value: A } | { ok: false; error: Error }> =>
  Effect.promise(async () => {
    try {
      return { ok: true, value: await action() } as const;
    } catch (cause) {
      return { ok: false, error: toError(cause) } as const;
    }
  });

export const routeId = (value: string | undefined): Effect.Effect<string, ParseRequestError> =>
  value === undefined
    ? Effect.fail(new ParseRequestError({ message: "Route identifier is missing" }))
    : Effect.try({
        try: () => decodeURIComponent(value),
        catch: () =>
          new ParseRequestError({ message: "Route identifier is not valid URL encoding" }),
      });

export const boundedInteger = (
  value: string | null,
  fallback: number,
  minimum: number,
  maximum: number,
): number => {
  if (value === null || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed)) {
    return fallback;
  }

  return Math.min(maximum, Math.max(minimum, parsed));
};

export const authorized = async (request: Request, env: Env): Promise<boolean> => {
  const authorization = request.headers.get("authorization");

  if (!authorization?.startsWith("Bearer ")) {
    return false;
  }

  const suppliedToken = authorization.slice("Bearer ".length);
  const expected = await readSecretOptional(env.MANIFOLD_TOKEN, "MANIFOLD_TOKEN");

  if (expected) {
    const suppliedDigest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(suppliedToken)),
    );

    const expectedDigest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected)),
    );

    let difference = 0;

    for (const [index, byte] of expectedDigest.entries()) {
      difference |= byte ^ (suppliedDigest[index] ?? 0);
    }

    if (difference === 0) {
      return true;
    }
  }

  return env.MANIFOLD_SYNC.getByName("default").authorizeManifoldAccessToken(suppliedToken);
};

export const authProvider = (value: string | undefined): AuthProvider | undefined => {
  if (value === "anilist" || value === "mal" || value === "mangadex") {
    return value;
  }

  return undefined;
};

export const oauthProvider = (value: string | undefined): OAuthProvider | undefined => {
  if (value === "anilist" || value === "mal") {
    return value;
  }

  return undefined;
};

/** Resolves the public API base URL from the Worker env, accepting a plain
 * string (local dev) or a Secrets Store binding fetched with `.get()`. */
export const resolveRedirectBase = (
  env: Pick<Env, "MANIFOLD_OAUTH_REDIRECT_BASE_URL">,
): Promise<string> =>
  readSecret(env.MANIFOLD_OAUTH_REDIRECT_BASE_URL, "MANIFOLD_OAUTH_REDIRECT_BASE_URL");

export const oauthApiBaseUrl = (base: string): string => {
  const trimmed = base.replace(/\/+$/, "");

  // Older deployments stored the bare origin; the router mounts SyncApi under /api.
  // NOTE: new URL() would discard the base's path for an absolute path arg — concatenate.
  return trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
};

export const oauthRedirectUri = (provider: OAuthProvider, base: string): string =>
  `${oauthApiBaseUrl(base)}/v1/auth/${provider}/callback`;

export const manifoldOAuthCallbackUri = (base: string): string =>
  `${oauthApiBaseUrl(base)}/v1/oauth/github/callback`;

export const anilistDeviceRedirectUri = (base: string): string =>
  `${oauthApiBaseUrl(base)}/v1/auth/anilist/device`;

/**
 * Optional browser landing path after OAuth callback. Only same-origin admin
 * paths are accepted so the open redirect stays scoped to this site.
 */
export const adminOAuthReturnPath = (value: string | null): string | undefined => {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim();

  if (!trimmed.startsWith("/admin")) {
    return undefined;
  }

  if (trimmed.startsWith("//") || trimmed.includes("://") || /[\s<>"']/.test(trimmed)) {
    return undefined;
  }

  return trimmed;
};

/** Public site origin (router), derived from the OAuth redirect base. */
export const publicSiteOrigin = (base: string): string => new URL(oauthApiBaseUrl(base)).origin;

export const isPublicOAuthRoute = (method: string, path: readonly string[]): boolean => {
  if (path[0] === "v1" && path[1] === "oauth") {
    return (
      (method === "GET" && path.length === 3 && path[2] === "authorize") ||
      (method === "GET" && path.length === 4 && path[2] === "github" && path[3] === "callback") ||
      (method === "POST" && path.length === 3 && path[2] === "token") ||
      (method === "POST" && path.length === 3 && path[2] === "device_authorization") ||
      ((method === "GET" || method === "POST") && path.length === 3 && path[2] === "device")
    );
  }

  if (method !== "GET" || path.length !== 4 || path[0] !== "v1" || path[1] !== "auth") {
    return false;
  }

  return (
    (path[3] === "callback" && oauthProvider(path[2]) !== undefined) ||
    (path[2] === "anilist" && path[3] === "device")
  );
};
