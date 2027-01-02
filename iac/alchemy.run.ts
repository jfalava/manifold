import * as Cloudflare from "@alchemy.run/cloudflare";
import { defineRouter } from "@jfalava/router";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ManifoldSync as ManifoldSyncClass } from "../api/src/manifold-sync";

import { createGuardedCloudflareHttpClient } from "./src/cloudflare-upload-guard";
import { loadDeployConfig, syncSecretBindings } from "./src/deploy-config";
import { createRouterTable } from "./src/router-table";

export const deployConfig = loadDeployConfig();

// This is binding metadata for the ManifoldApi host, not a standalone
// resource. ManifoldApi is retained below so the binding and its Durable
// Object namespace remain part of the stack's declared lifecycle.
export const ManifoldSync = Cloudflare.DurableObject<ManifoldSyncClass>("ManifoldSync");

// Backups are independently retained so a stack teardown cannot remove the
// R2 recovery path along with the Worker.
export const RegistryBackups = Cloudflare.R2.Bucket("RegistryBackups", {
  name: deployConfig.backupsBucket,
  // Nightly backups are for disasters; the live registry keeps every read,
  // so a year of them is enough.
  lifecycleRules: [
    {
      id: "expire-registry-backups",
      prefix: "registry/",
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 365 * 24 * 60 * 60 } },
    },
  ],
}).pipe(RemovalPolicy.retain());

// Token-free history of the registry, one file per entry, which the 03:00 cron
// commits after the R2 backup. A binding marker only: the first repo the
// Worker creates makes the namespace. `alchemy dev` binds it remotely, so a
// dev export writes to the same repo.
export const RegistryHistory = Cloudflare.Artifacts.Namespace("RegistryHistory", {
  namespace: deployConfig.historyNamespace,
});

// The Store provider discovers and adopts the account store by name; it never
// creates or rotates secret records and never deletes the shared store. Pinned
// remote so `alchemy dev` binds the real account secrets instead of an empty
// local simulator store.
export const SharedSecretsStore = Cloudflare.SecretsStore.Store("SharedSecretsStore").pipe(
  Alchemy.remote(),
);

// Retained with its two metadata indexes, which a destroy deletes on their own.
// Cloudflare does not index the vectors already stored when a metadata index is
// recreated, so filters on anilistId and malId would miss them until each one
// is upserted again.
export const MangaDexIndex = Cloudflare.Vectorize.Index("MangaDexIndex", {
  name: deployConfig.vectorIndex,
  dimensions: 1024,
  metric: "cosine",
  description: "MangaDex manga title embeddings for AniList canonical matching",
}).pipe(RemovalPolicy.retain());

export const MangaDexAniListMetadataIndex = Effect.gen(function* () {
  const index = yield* MangaDexIndex;

  return yield* Cloudflare.Vectorize.MetadataIndex("MangaDexAniListMetadataIndex", {
    indexName: index.indexName,
    propertyName: "anilistId",
    indexType: "string",
  }).pipe(RemovalPolicy.retain());
});

export const MangaDexMalMetadataIndex = Effect.gen(function* () {
  const index = yield* MangaDexIndex;

  return yield* Cloudflare.Vectorize.MetadataIndex("MangaDexMalMetadataIndex", {
    indexName: index.indexName,
    propertyName: "malId",
    indexType: "string",
  }).pipe(RemovalPolicy.retain());
});

const debugObservability = {
  enabled: true,
  headSamplingRate: 1,
  logs: {
    enabled: true,
    invocationLogs: true,
    headSamplingRate: 1,
    persist: true,
  },
  traces: {
    enabled: true,
    headSamplingRate: 1,
    persist: true,
  },
} as const;

export const ManifoldApi = Cloudflare.Worker("ManifoldApi", {
  name: deployConfig.workers.api,
  main: "../api/src/index.ts",
  workersDev: false,
  observability: debugObservability,
  compatibility: {
    date: "2026-08-20",
    flags: ["nodejs_compat"],
  },
  assets: {
    directory: "../api/catalog-assets",
    runWorkerFirst: true,
  },
  crons: ["0 3 * * *"],
  env: {
    AI: Cloudflare.Workers.AI(),
    MANGADEX_INDEX: MangaDexIndex,
    MANIFOLD_SYNC: ManifoldSync,
    REGISTRY_BACKUPS: RegistryBackups,
    REGISTRY_HISTORY: RegistryHistory,
    ENVIRONMENT: "production",
    ...(deployConfig.domain !== undefined ? { PUBLIC_HOSTNAME: deployConfig.domain } : null),
    REGISTRY_HISTORY_AUTHOR_NAME: deployConfig.historyAuthor.name,
    REGISTRY_HISTORY_AUTHOR_EMAIL: deployConfig.historyAuthor.email,
    ...(deployConfig.anilist.trackerClientId !== undefined
      ? { ANILIST_TRACKER_CLIENT_ID: deployConfig.anilist.trackerClientId }
      : null),
  },
}).pipe(RemovalPolicy.retain());

export const Worker = ManifoldApi;

export const ManifoldDocsAssets = Cloudflare.Website.StaticSite("ManifoldDocsAssets", {
  name: deployConfig.workers.docsAssets,
  cwd: "../docs",
  command: "bun run build",
  outdir: "dist",
  workersDev: false,
  compatibility: {
    date: "2026-08-20",
    flags: ["nodejs_compat"],
  },
  assets: { notFoundHandling: "404-page" },
});

export type WorkerEnv = Cloudflare.InferEnv<typeof ManifoldApi>;

export const ManifoldDocs = Cloudflare.Worker("ManifoldDocs", {
  name: deployConfig.workers.docs,
  main: "../docs/src/worker.ts",
  workersDev: false,
  observability: debugObservability,
  compatibility: {
    date: "2026-08-20",
    flags: ["nodejs_compat"],
  },
  env: {
    DOCS_ASSETS: ManifoldDocsAssets,
  },
});

export const ManifoldAdmin = Cloudflare.Website.Vite("ManifoldAdmin", {
  name: deployConfig.workers.admin,
  rootDir: "../admin",
  // Same pattern as jfa.dev keweke: explicit server entry + assets config.
  // runWorkerFirst: true so service-binding traffic (router → ADMIN.fetch)
  // always hits src/server.ts, which serves client files via env.ASSETS.
  main: "src/server.ts",
  assets: {
    runWorkerFirst: true,
  },
  workersDev: false,
  observability: debugObservability,
  memo: {
    include: ["**/*"],
    lockfile: true,
  },
  env: {
    // Direct service binding: the admin API calls the sync API
    // without a public-hostname round trip (same-zone subrequests 522).
    SYNC_API: ManifoldApi,
    ...(deployConfig.domain !== undefined
      ? { MANIFOLD_API_ORIGIN: `https://${deployConfig.domain}/api` }
      : null),
    ...(deployConfig.access.issuer !== undefined
      ? { CF_ACCESS_ISSUER: deployConfig.access.issuer }
      : null),
    ...(deployConfig.access.audience !== undefined
      ? { CF_ACCESS_AUDIENCE: deployConfig.access.audience }
      : null),
  },
});

// Both of the router's blocklists, edited by hand in the dashboard (see
// iac/README.md). Every stage shares it, so no stage may delete it.
export const RouterBlocklist = Cloudflare.KV.Namespace("RouterBlocklist", {
  title: deployConfig.blocklistKv,
}).pipe(adopt(true), RemovalPolicy.retain());

const routerServices = {
  SYNC_API: ManifoldApi,
  ...(deployConfig.docs ? { DOCS_WORKER: ManifoldDocs } : null),
  ...(deployConfig.admin ? { ADMIN: ManifoldAdmin } : null),
};

const activeRouterTable = createRouterTable({
  ...(deployConfig.domain !== undefined ? { domain: deployConfig.domain } : null),
  docs: deployConfig.docs,
  admin: deployConfig.admin,
});

// The whole Worker is the package: it checks the blocklists, then follows the table.
export const ManifoldRouter = Cloudflare.Worker("ManifoldRouter", {
  name: deployConfig.workers.router,
  main: import.meta.resolve("@jfalava/router/worker"),
  ...(deployConfig.domain !== undefined ? { domain: deployConfig.domain } : null),
  workersDev: deployConfig.domain === undefined,
  observability: debugObservability,
  compatibility: {
    date: "2026-08-20",
    flags: ["nodejs_compat"],
  },
  env: {
    ...routerServices,
    ROUTER: defineRouter(routerServices, activeRouterTable),
    ROUTER_BLOCKLIST: RouterBlocklist,
  },
});

export default Alchemy.Stack(
  deployConfig.stackName,
  {
    providers: Cloudflare.providers().pipe(
      Layer.provideMerge(createGuardedCloudflareHttpClient(deployConfig.workers.api)),
    ),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    // Secret values live only in the account Secrets Store; deployments bind
    // them as `secrets_store_secret` descriptors and never read or rotate
    // them (the HTTP guard in src/cloudflare-upload-guard.ts blocks secret
    // record writes and deletes at the API level). Removing a managed
    // `Secret` declaration from this file schedules its cloud delete, so
    // forget the state rows with `alchemy state delete` BEFORE deploying
    // binding-only code (see iac/README.md).
    const mangaDexIndex = yield* MangaDexIndex;
    yield* MangaDexAniListMetadataIndex;
    yield* MangaDexMalMetadataIndex;

    // The store is account-scoped and already exists; the provider adopts it
    // and never deletes it. Secret values are created and rotated manually in
    // Cloudflare outside this deployment; deployments only bind them as
    // `secrets_store_secret` descriptors.
    const sharedSecretsStore = yield* SharedSecretsStore;
    const syncApiResource = yield* ManifoldApi;
    yield* syncApiResource.bind("SyncSecretsStoreBindings", {
      bindings: syncSecretBindings(deployConfig.secretsStore).map(
        ({ bindingName, secretName }) => ({
          type: "secrets_store_secret" as const,
          name: bindingName,
          secretName,
          storeId: sharedSecretsStore.storeId,
        }),
      ),
    });

    const router = yield* ManifoldRouter;
    const dfAdmin = deployConfig.admin ? yield* ManifoldAdmin : undefined;

    if (dfAdmin !== undefined) {
      yield* dfAdmin.bind("ManifoldAdminSecretsStoreBindings", {
        bindings: [
          {
            type: "secrets_store_secret" as const,
            name: "MANIFOLD_TOKEN",
            secretName: deployConfig.secretsStore.apiToken,
            storeId: sharedSecretsStore.storeId,
          },
        ],
      });
    }

    return {
      url: router.url,
      routerUrl: router.url,
      apiUrl: Output.interpolate`${router.url}/api`,
      docsUrl: deployConfig.docs ? router.url : null,
      adminUrl:
        dfAdmin !== undefined ? (dfAdmin.url ?? Output.interpolate`${router.url}/admin`) : null,
      paperbackUrl: Output.interpolate`${router.url}/paperback`,
      mangaDexIndex: mangaDexIndex.indexName,
    };
  }),
);
