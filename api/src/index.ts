/** Hono / Worker entry — platform async callbacks. */
/** @effect-diagnostics asyncFunction:off */
import { epochMillisNow, hostLogError, hostLogInfo } from "./effect-host";
import { exportRegistryHistory } from "./registry-history";
import { Hono } from "hono";
import { Effect, Schema } from "effect";
import { catalogApp } from "./catalog";
import { ErrorBody } from "@manifold/contract";
import {
  authorized,
  isPublicOAuthRoute,
  json,
  jsonEncoded,
  ParseRequestError,
  ResponseEncodeError,
  tryPromise,
} from "./http";
import type { RouteContext, RouteError } from "./http";
import { ManifoldSync } from "./manifold-sync";
import { handleAuth, handleHealth } from "./routes/health-auth";
import { handleBackups } from "./routes/backups";
import { handleCanonical } from "./routes/canonical";
import { handleMangaDex } from "./routes/mangadex";
import { handleOps } from "./routes/ops";
import { handleDevice } from "./routes/device";
import { handleOAuth } from "./routes/oauth";
import { handleRegistry } from "./routes/registry";
import type { Env } from "./types";

export { ManifoldSync };

export type { Env };

const handle = (request: Request, env: Env): Effect.Effect<Response, RouteError> =>
  Effect.gen(function* () {
    const url = new URL(request.url);
    const path = url.pathname.split("/").filter(Boolean);
    const ctx: RouteContext = { request, env, url, path };

    const health = yield* handleHealth(ctx);

    if (health) {
      return health;
    }

    if (
      !isPublicOAuthRoute(request.method, path) &&
      !(yield* tryPromise(() => authorized(request, env)))
    ) {
      return jsonEncoded(ErrorBody, { error: "Unauthorized" }, 401);
    }

    const oauth = yield* handleOAuth(ctx);

    if (oauth) {
      return oauth;
    }

    const device = yield* handleDevice(ctx);

    if (device) {
      return device;
    }

    const canonical = yield* handleCanonical(ctx);

    if (canonical) {
      return canonical;
    }

    const backups = yield* handleBackups(ctx);

    if (backups) {
      return backups;
    }

    const registry = yield* handleRegistry(ctx);

    if (registry) {
      return registry;
    }

    const mangadex = yield* handleMangaDex(ctx);

    if (mangadex) {
      return mangadex;
    }

    const ops = yield* handleOps(ctx);

    if (ops) {
      return ops;
    }

    const auth = yield* handleAuth(ctx);

    if (auth) {
      return auth;
    }

    return jsonEncoded(ErrorBody, { error: "Not found" }, 404);
  });

const app: Hono<{ Bindings: Env }> = new Hono<{ Bindings: Env }>()
  .use("*", async (c, next) => {
    const publicHostname = c.env.PUBLIC_HOSTNAME?.trim();

    if (
      publicHostname !== undefined &&
      publicHostname.length > 0 &&
      new URL(c.req.url).hostname !== publicHostname
    ) {
      return jsonEncoded(ErrorBody, { error: "Not found" }, 404);
    }

    return next();
  })
  .route("/", catalogApp)
  .all("*", async (c) => {
    try {
      return await Effect.runPromise(handle(c.req.raw, c.env));
    } catch (error) {
      if (error instanceof ResponseEncodeError) {
        // Avoid re-entering encode on the error path — plain json.
        return json(
          { error: "Internal server error", details: "Response failed schema encode" },
          500,
        );
      }

      if (error instanceof ParseRequestError) {
        return jsonEncoded(ErrorBody, { error: "Invalid request", details: error.message }, 400);
      }

      if (error instanceof Schema.SchemaError) {
        hostLogError(`[manifold/api] schema error:${error.message}`);

        return jsonEncoded(ErrorBody, { error: "Invalid request", details: error.message }, 400);
      }

      const message = error instanceof Error ? error.message : "Internal server error";
      hostLogError(`[manifold/api] request failed:${message}`);

      // Public routes and a failing bearer check also end up here, so only a
      // caller that presents a valid bearer is shown the cause.
      const trusted = await authorized(c.req.raw, c.env).catch(() => false);

      return jsonEncoded(ErrorBody, { error: trusted ? message : "Internal server error" }, 500);
    }
  });

const worker = {
  fetch: (request: Request, env: Env, executionContext: ExecutionContext) =>
    app.fetch(request, env, executionContext),
  scheduled: async (_controller: ScheduledController, env: Env): Promise<void> => {
    const sync = env.MANIFOLD_SYNC.getByName("default");
    const logFailure = (step: string, error: unknown) =>
      hostLogError(
        `[manifold/api] ${step} failed:${error instanceof Error ? error.message : String(error)}`,
      );

    try {
      // Compaction shrinks the backup but never stands in its way.
      try {
        const compacted = await sync.compactReadBursts();
        hostLogInfo(
          `[manifold/api] compacted ${compacted.reads} bulk-marked reads into ${compacted.bursts} bursts`,
        );
      } catch (error) {
        logFailure("read compaction", error);
      }

      const backup = await sync.backupRegistry();
      hostLogInfo(`[manifold/api] scheduled registry backup:${backup.key}`);
    } finally {
      // The history export never fails the backup, and still runs when the backup failed.
      try {
        const history = await exportRegistryHistory(env, epochMillisNow());
        hostLogInfo(
          `[manifold/api] registry history:${history.commit ?? "unchanged"} +${history.added} ~${history.changed} -${history.removed}`,
        );
      } catch (error) {
        logFailure("registry history", error);
      }
    }
  },
};

export default worker;
