/** @effect-diagnostics asyncFunction:off */
/**
 * Host-side AniList outbox drain (`manifold ops drain-anilist`).
 *
 * Same contract as the packages/paperback-runtime device drain:
 *   GET  /v1/ops/pending/anilist → execute GraphQL → POST /v1/ops/complete
 *
 * Runs on a non-Cloudflare egress IP (prefer IPv6). The AniList writes are the
 * device's own client from @manifold/paperback-runtime/anilist; only the
 * transport differs (fetch here, Application.scheduleRequest on device).
 */
import { isString, manifoldUserAgent } from "@manifold/json";
import {
  AniListUnavailableError,
  createAniListClient,
  decodeAniListViewer,
  isAniListServiceFailure,
  viewerQuery,
} from "@manifold/paperback-runtime/anilist";
import type { AniListServiceFailure, AniListTransport } from "@manifold/paperback-runtime/anilist";
import { Effect } from "effect";

import { parsePendingAniListOp } from "@manifold/contract";
import type { PendingAniListOp } from "@manifold/contract";

export type { PendingAniListOp };

import { cliError, fromPromise, platformFetch, runHost } from "@/effect-kit";
import type { CliEffectError } from "@/effect-kit";

const DRAIN_BATCH_LIMIT = 25;

export type DrainApiClient = {
  readonly pendingAniListOps: (limit?: number) => Promise<readonly PendingAniListOp[]>;
  readonly completeOps: (
    results: readonly {
      readonly opId: string;
      readonly ok: boolean;
      readonly error?: string;
      readonly mediaListEntryId?: number;
    }[],
  ) => Promise<{ updated: number }>;
};

export type DrainPassSummary = {
  readonly fetched: number;
  readonly ok: number;
  readonly failed: number;
  readonly reported: number;
};

export type DrainOpResult = {
  readonly opId: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly mediaListEntryId?: number;
  readonly kind: string;
};

const errorText = (cause: unknown): string => {
  if (cause instanceof Error) {
    return cause.message;
  }

  if (isString(cause)) {
    return cause;
  }

  return "unknown error";
};

export const aniListFetchTransport: AniListTransport = {
  post: async ({ url, headers, body }) => {
    // The looping drain is an unattended service: a stalled connection must
    // fail the pass instead of hanging it.
    const response = await platformFetch(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(30_000),
    });

    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      text: await response.text(),
    };
  },
  sleep: (ms) => Bun.sleep(ms),
  userAgent: manifoldUserAgent("cli-drain"),
};

let aniList = createAniListClient(aniListFetchTransport);

/**
 * Promise boundary for the op writes. A rejected token, an outage or a rate
 * limit keeps its class so the pass can stop on it; every other rejection is
 * about the op and flattens like fromPromise.
 */
const fromAniListWrite = <A>(
  action: () => Promise<A>,
): Effect.Effect<A, CliEffectError | AniListServiceFailure> =>
  Effect.tryPromise({
    try: action,
    catch: (cause) => (isAniListServiceFailure(cause) ? cause : cliError(errorText(cause))),
  });

const fetchViewerIdEffect = (token: string): Effect.Effect<number, CliEffectError> =>
  fromPromise(() => aniList.aniListRequest(token, viewerQuery, {}, decodeAniListViewer)).pipe(
    Effect.map((data) => data.Viewer.id),
  );

/**
 * Whether AniList answers a request that no op can break. Asked after an op
 * got HTTP 5xx, to tell an outage from a request AniList cannot handle.
 */
const aniListAnswers = (token: string): Effect.Effect<boolean> =>
  fetchViewerIdEffect(token).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const opTitle = (op: PendingAniListOp): string | undefined => {
  const anilistId = op.payload["anilistId"];

  return isString(anilistId) ? anilistId : undefined;
};

const executeOpEffect = (
  token: string,
  op: PendingAniListOp,
  mediaListEntryIds: Readonly<Record<string, number>> | undefined,
): Effect.Effect<number | undefined, CliEffectError | AniListServiceFailure> =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => parsePendingAniListOp(op),
      catch: (cause) =>
        cliError(cause instanceof Error ? cause.message : `op ${op.opId}: parse failed`),
    });

    switch (parsed.kind) {
      case "anilist.status": {
        const result = yield* fromAniListWrite(() =>
          aniList.saveAniListStatus(token, parsed.anilistId, parsed.status),
        );

        return result.mediaListEntryId;
      }

      case "anilist.progress": {
        yield* fromAniListWrite(() =>
          aniList.saveAniListProgress(token, parsed.anilistId, parsed.progress),
        );

        return undefined;
      }

      case "anilist.fields": {
        yield* fromAniListWrite(() =>
          aniList.saveAniListFields(token, parsed.anilistId, parsed.change),
        );

        return parsed.mediaListEntryId;
      }

      case "anilist.delete": {
        if (mediaListEntryIds !== undefined && mediaListEntryIds[parsed.anilistId] === undefined) {
          // The lookup completed and the title is absent, so the desired state
          // is already true. This also makes a replay safe after the delete
          // was applied but its completion acknowledgement was lost.
          return undefined;
        }

        // The payload id can be stale; prefer the id AniList reports now.
        const listEntryId = mediaListEntryIds?.[parsed.anilistId] ?? parsed.mediaListEntryId;

        if (listEntryId === undefined) {
          return yield* cliError(`op ${parsed.opId}: no mediaListEntryId for ${parsed.anilistId}`);
        }

        const deleted = yield* fromAniListWrite(() =>
          aniList.deleteAniListEntry(token, listEntryId),
        );

        if (!deleted) {
          return yield* cliError(
            `DeleteMediaListEntry did not confirm deletion for ${listEntryId}`,
          );
        }

        return listEntryId;
      }
    }
  });

/**
 * One drain pass: fetch pending anilist:* ops, execute, report outcomes.
 * Empty queue is success with zeros.
 *
 * Fails, after reporting the ops already done, when AniList rejected the
 * token, was unreachable or kept rate limiting. The op that hit it and the ops
 * after it are not reported: the API blocks an op after five reported
 * failures, and none of those failures is about the op.
 *
 * An HTTP 5xx stops the pass only when AniList is down. If it still answers a
 * viewer query, the 5xx is reported as that op's failure and later ops for the
 * same title are left for the next pass.
 */
export const drainAniListOpsPassEffect = (
  api: DrainApiClient,
  anilistToken: string,
  options?: { readonly limit?: number },
): Effect.Effect<DrainPassSummary, CliEffectError> =>
  Effect.gen(function* () {
    const limit = options?.limit ?? DRAIN_BATCH_LIMIT;

    const ops = yield* fromPromise(() => api.pendingAniListOps(limit)).pipe(
      Effect.mapError((cause) => cliError(`pending AniList ops failed: ${errorText(cause)}`)),
    );

    if (ops.length === 0) {
      return { fetched: 0, ok: 0, failed: 0, reported: 0 };
    }

    const needsListEntryIds = ops.some((op) => op.kind === "anilist.delete");

    const mediaListEntryIds = needsListEntryIds
      ? yield* fetchViewerIdEffect(anilistToken).pipe(
          Effect.flatMap((userId) =>
            fromPromise(() => aniList.fetchAniListMediaListEntryIds(anilistToken, userId)),
          ),
        )
      : undefined;

    const results: DrainOpResult[] = [];
    let stoppedBy: AniListServiceFailure | undefined;

    // Titles whose op got HTTP 5xx in this pass. Their later ops wait for the
    // retry, so a newer change is never applied before an older one.
    const waiting = new Set<string>();

    for (const op of ops) {
      const title = opTitle(op);

      if (title !== undefined && waiting.has(title)) {
        continue;
      }

      const outcome = yield* executeOpEffect(anilistToken, op, mediaListEntryIds).pipe(
        Effect.map((mediaListEntryId) => ({
          ok: true as const,
          mediaListEntryId,
        })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, cause: error })),
      );

      if (!outcome.ok && isAniListServiceFailure(outcome.cause)) {
        const { cause } = outcome;

        if (
          cause instanceof AniListUnavailableError &&
          cause.reason === "server" &&
          (yield* aniListAnswers(anilistToken))
        ) {
          // AniList is up, so the 5xx is about this op. Count the attempt:
          // unreported, the op would be retried first on every pass, never
          // block and hold up everything behind it.
          results.push({ opId: op.opId, ok: false, error: cause.message, kind: op.kind });

          if (title !== undefined) {
            waiting.add(title);
          }

          continue;
        }

        stoppedBy = cause;
        break;
      }

      if (!outcome.ok) {
        results.push({
          opId: op.opId,
          ok: false,
          error: errorText(outcome.cause),
          kind: op.kind,
        });
        continue;
      }

      results.push({
        opId: op.opId,
        ok: true,
        kind: op.kind,
        ...(outcome.mediaListEntryId !== undefined && {
          mediaListEntryId: outcome.mediaListEntryId,
        }),
      });
    }

    const reportBody = results.map((r) => ({
      opId: r.opId,
      ok: r.ok,
      ...(r.error !== undefined && { error: r.error }),
      ...(r.mediaListEntryId !== undefined && { mediaListEntryId: r.mediaListEntryId }),
    }));

    const stopped =
      stoppedBy === undefined
        ? undefined
        : `${stoppedBy.message}: ${ops.length - results.length} of ${ops.length} AniList operations stay pending and were not counted as failed.`;

    const updated =
      reportBody.length === 0
        ? 0
        : (yield* fromPromise(() => api.completeOps(reportBody)).pipe(
            Effect.mapError((cause) =>
              // Keep the reason the pass stopped when the report fails too.
              cliError(
                `${stopped === undefined ? "" : `${stopped} `}complete ops failed: ${errorText(cause)}`,
              ),
            ),
          )).updated;

    if (stopped !== undefined) {
      return yield* cliError(stopped);
    }

    return {
      fetched: ops.length,
      ok: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      reported: updated,
    };
  });

export const drainAniListOpsPass = (
  api: DrainApiClient,
  anilistToken: string,
  options?: { readonly limit?: number },
): Promise<DrainPassSummary> => runHost(drainAniListOpsPassEffect(api, anilistToken, options));

/** @internal Tests drop request spacing and restore it afterwards. */
export const __drainTest = {
  resetThrottle: (): void => {
    aniList = createAniListClient({ ...aniListFetchTransport, minRequestSpacingMs: 0 });
  },
  restoreThrottle: (): void => {
    aniList = createAniListClient(aniListFetchTransport);
  },
};
