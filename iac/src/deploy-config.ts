/** @effect-diagnostics nodeBuiltinImport:off */
/** @effect-diagnostics processEnv:off */
/** @effect-diagnostics schemaSync:off */
/** @effect-diagnostics globalConsole:off */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { Option, Schema } from "effect";

const DEPLOY_CONFIG_FILENAME = "manifold.deploy.json";
const DEFAULT_CONFIG_DIR = resolve(import.meta.dirname, "..");

const NonEmptyString = Schema.String.check(Schema.isMinLength(1));

const PartialWorkersSchema = Schema.Struct({
  router: Schema.optionalKey(NonEmptyString),
  api: Schema.optionalKey(NonEmptyString),
  admin: Schema.optionalKey(NonEmptyString),
  docs: Schema.optionalKey(NonEmptyString),
  docsAssets: Schema.optionalKey(NonEmptyString),
});

const PartialHistoryAuthorSchema = Schema.Struct({
  name: Schema.optionalKey(NonEmptyString),
  email: Schema.optionalKey(NonEmptyString),
});

const PartialAccessSchema = Schema.Struct({
  issuer: Schema.optionalKey(NonEmptyString),
  audience: Schema.optionalKey(NonEmptyString),
  cookieDomain: Schema.optionalKey(NonEmptyString),
});

const PartialAniListSchema = Schema.Struct({
  trackerClientId: Schema.optionalKey(NonEmptyString),
  adminClientId: Schema.optionalKey(NonEmptyString),
});

const PartialSecretsStoreSchema = Schema.Struct({
  apiToken: Schema.optionalKey(NonEmptyString),
  oauthTokenEncryptionSecret: Schema.optionalKey(NonEmptyString),
  oauthRedirectBaseUrl: Schema.optionalKey(NonEmptyString),
  githubClientId: Schema.optionalKey(NonEmptyString),
  githubClientSecret: Schema.optionalKey(NonEmptyString),
  githubAllowedUserId: Schema.optionalKey(NonEmptyString),
  anilistClientId: Schema.optionalKey(NonEmptyString),
  anilistClientSecret: Schema.optionalKey(NonEmptyString),
  malClientId: Schema.optionalKey(NonEmptyString),
  malClientSecret: Schema.optionalKey(NonEmptyString),
  mangadexClientId: Schema.optionalKey(NonEmptyString),
  mangadexClientSecret: Schema.optionalKey(NonEmptyString),
  mangadexUsername: Schema.optionalKey(NonEmptyString),
  mangadexPassword: Schema.optionalKey(NonEmptyString),
});

const DeployFileSchema = Schema.Struct({
  domain: Schema.optionalKey(NonEmptyString),
  docs: Schema.optionalKey(Schema.Boolean),
  admin: Schema.optionalKey(Schema.Boolean),
  stackName: Schema.optionalKey(NonEmptyString),
  backupsBucket: Schema.optionalKey(NonEmptyString),
  historyNamespace: Schema.optionalKey(NonEmptyString),
  historyAuthor: Schema.optionalKey(PartialHistoryAuthorSchema),
  vectorIndex: Schema.optionalKey(NonEmptyString),
  blocklistKv: Schema.optionalKey(NonEmptyString),
  workers: Schema.optionalKey(PartialWorkersSchema),
  access: Schema.optionalKey(PartialAccessSchema),
  anilist: Schema.optionalKey(PartialAniListSchema),
  secretsStore: Schema.optionalKey(PartialSecretsStoreSchema),
});

const JsonTextSchema = Schema.fromJsonString(Schema.Unknown);

export type DeployWorkers = {
  readonly router: string;
  readonly api: string;
  readonly admin: string;
  readonly docs: string;
  readonly docsAssets: string;
};

export type HistoryAuthorConfig = {
  readonly name: string;
  readonly email: string;
};

export type AccessConfig = {
  readonly issuer: string | undefined;
  readonly audience: string | undefined;
  readonly cookieDomain: string | undefined;
};

export type AniListConfig = {
  readonly trackerClientId: string | undefined;
  readonly adminClientId: string | undefined;
};

export type SecretsStoreConfig = {
  readonly apiToken: string;
  readonly oauthTokenEncryptionSecret: string;
  readonly oauthRedirectBaseUrl: string;
  readonly githubClientId: string;
  readonly githubClientSecret: string;
  readonly githubAllowedUserId: string;
  readonly anilistClientId: string;
  readonly anilistClientSecret: string;
  readonly malClientId: string;
  readonly malClientSecret: string;
  readonly mangadexClientId: string;
  readonly mangadexClientSecret: string;
  readonly mangadexUsername: string;
  readonly mangadexPassword: string;
};

export type DeployConfig = {
  readonly stackName: string;
  readonly domain: string | undefined;
  readonly docs: boolean;
  readonly admin: boolean;
  readonly backupsBucket: string;
  readonly historyNamespace: string;
  readonly historyAuthor: HistoryAuthorConfig;
  readonly vectorIndex: string;
  readonly blocklistKv: string;
  readonly workers: DeployWorkers;
  readonly access: AccessConfig;
  readonly anilist: AniListConfig;
  readonly secretsStore: SecretsStoreConfig;
  readonly configPath: string | undefined;
};

export type DeployConfigEnv = {
  readonly MANIFOLD_STACK_NAME: string;
  readonly MANIFOLD_DOMAIN: string;
  readonly MANIFOLD_DEPLOY_DOCS: string;
  readonly MANIFOLD_DEPLOY_ADMIN: string;
  readonly MANIFOLD_BACKUPS_BUCKET: string;
  readonly MANIFOLD_HISTORY_NAMESPACE: string;
  readonly MANIFOLD_VECTOR_INDEX: string;
  readonly MANIFOLD_BLOCKLIST_KV: string;
  readonly MANIFOLD_ROUTER_NAME: string;
  readonly MANIFOLD_API_NAME: string;
  readonly MANIFOLD_ADMIN_NAME: string;
  readonly MANIFOLD_DOCS_NAME: string;
  readonly MANIFOLD_DOCS_ASSETS_NAME: string;
  readonly MANIFOLD_ACCESS_ISSUER: string;
  readonly MANIFOLD_ACCESS_AUDIENCE: string;
  readonly MANIFOLD_ACCESS_COOKIE_DOMAIN: string;
  readonly MANIFOLD_ANILIST_TRACKER_CLIENT_ID: string;
  readonly MANIFOLD_ANILIST_ADMIN_CLIENT_ID: string;
  readonly MANIFOLD_DEPLOY_CONFIG: string;
};

export const DEFAULT_SECRETS_STORE: SecretsStoreConfig = {
  apiToken: "MANIFOLD_TOKEN",
  oauthTokenEncryptionSecret: "MANIFOLD_OAUTH_TOKEN_ENCRYPTION_SECRET",
  oauthRedirectBaseUrl: "MANIFOLD_OAUTH_REDIRECT_BASE_URL",
  githubClientId: "MANIFOLD_GITHUB_CLIENT_ID",
  githubClientSecret: "MANIFOLD_GITHUB_CLIENT_SECRET",
  githubAllowedUserId: "MANIFOLD_GITHUB_ALLOWED_USER_ID",
  anilistClientId: "MANIFOLD_ANILIST_CLIENT_ID",
  anilistClientSecret: "MANIFOLD_ANILIST_CLIENT_SECRET",
  malClientId: "MANIFOLD_MAL_CLIENT_ID",
  malClientSecret: "MANIFOLD_MAL_CLIENT_SECRET",
  mangadexClientId: "MANIFOLD_MANGADEX_CLIENT_ID",
  mangadexClientSecret: "MANIFOLD_MANGADEX_CLIENT_SECRET",
  mangadexUsername: "MANIFOLD_MANGADEX_USERNAME",
  mangadexPassword: "MANIFOLD_MANGADEX_PASSWORD",
};

export const DEFAULT_DEPLOY_CONFIG: Omit<DeployConfig, "configPath"> = {
  stackName: "Manifold",
  domain: undefined,
  docs: true,
  admin: true,
  backupsBucket: "manifold-registry-backups",
  historyNamespace: "manifold",
  historyAuthor: {
    name: "Manifold",
    email: "registry@manifold.local",
  },
  vectorIndex: "manifold-mangadex",
  blocklistKv: "manifold-router-blocklist",
  workers: {
    router: "manifold-router",
    api: "manifold-api",
    admin: "manifold-admin",
    docs: "manifold-docs",
    docsAssets: "manifold-docs-assets",
  },
  access: {
    issuer: undefined,
    audience: undefined,
    cookieDomain: undefined,
  },
  anilist: {
    trackerClientId: undefined,
    adminClientId: undefined,
  },
  secretsStore: DEFAULT_SECRETS_STORE,
};

export type DeployOverrides = Partial<{
  readonly domain: string | undefined;
  readonly docs: boolean;
  readonly admin: boolean;
  readonly stackName: string;
  readonly backupsBucket: string;
  readonly historyNamespace: string;
  readonly historyAuthor: Partial<HistoryAuthorConfig>;
  readonly vectorIndex: string;
  readonly blocklistKv: string;
  readonly workers: Partial<DeployWorkers>;
  readonly access: Partial<AccessConfig>;
  readonly anilist: Partial<AniListConfig>;
  readonly secretsStore: Partial<SecretsStoreConfig>;
}>;

type DeployFile = typeof DeployFileSchema.Type;

const HostEnvSchema = Schema.Struct({
  process: Schema.Struct({
    env: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.String)),
  }),
});

const trimmedEnv = (key: string): string | undefined => {
  const host = Schema.decodeOption(HostEnvSchema)(globalThis);

  if (Option.isNone(host)) {
    return undefined;
  }

  const raw = host.value.process.env[key];

  if (raw === undefined) {
    return undefined;
  }

  const value = raw.trim();

  return value.length > 0 ? value : undefined;
};

const currentCwd = (): string => resolve(".");

const envBoolean = (key: string): boolean | undefined => {
  const raw = trimmedEnv(key);

  if (raw === undefined) {
    return undefined;
  }

  const normalized = raw.toLowerCase();

  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  throw new Error(`${key} must be a boolean-like value, got '${raw}'.`);
};

const resolveConfigPath = (path: string): string =>
  isAbsolute(path) ? path : resolve(currentCwd(), path);

const discoverConfigPath = (explicit: string | undefined): string | undefined => {
  if (explicit !== undefined && explicit.length > 0) {
    const path = resolveConfigPath(explicit);

    if (!existsSync(path)) {
      throw new Error(`Deploy config not found at ${path}.`);
    }

    return path;
  }

  const envPath = trimmedEnv("MANIFOLD_DEPLOY_CONFIG");

  if (envPath !== undefined) {
    const path = resolveConfigPath(envPath);

    if (!existsSync(path)) {
      console.warn(
        `MANIFOLD_DEPLOY_CONFIG points to ${path}, which does not exist; using env and defaults.`,
      );

      return undefined;
    }

    return path;
  }

  const cwdFile = join(currentCwd(), DEPLOY_CONFIG_FILENAME);

  if (existsSync(cwdFile)) {
    return cwdFile;
  }

  const iacFile = join(DEFAULT_CONFIG_DIR, DEPLOY_CONFIG_FILENAME);

  return existsSync(iacFile) ? iacFile : undefined;
};

const isRecord = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseDeployFile = (raw: string, path: string): DeployFile => {
  let parsed: unknown;

  try {
    parsed = Schema.decodeSync(JsonTextSchema)(raw);
  } catch (error) {
    throw new Error(
      `Could not parse deploy config at ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (!isRecord(parsed)) {
    throw new Error(`Deploy config at ${path} must be a JSON object.`);
  }

  try {
    return Schema.decodeUnknownSync(DeployFileSchema)(parsed);
  } catch (error) {
    throw new Error(
      `Invalid deploy config at ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

const pickRequired = (
  override: string | undefined,
  envKey: string,
  fromFile: string | undefined,
  fallback: string,
): string => {
  const fromOverride = override?.trim();

  if (fromOverride !== undefined && fromOverride.length > 0) {
    return fromOverride;
  }

  return trimmedEnv(envKey) ?? fromFile?.trim() ?? fallback;
};

const pickOptional = (
  hasOverride: boolean,
  override: string | undefined,
  envKey: string,
  fromFile: string | undefined,
): string | undefined => {
  if (hasOverride) {
    const trimmed = override?.trim();

    return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
  }

  return trimmedEnv(envKey) ?? fromFile?.trim();
};

const resolveWorkers = (
  overrides: Partial<DeployWorkers> | undefined,
  fromFile: DeployFile["workers"],
): DeployWorkers => ({
  router: pickRequired(
    overrides?.router,
    "MANIFOLD_ROUTER_NAME",
    fromFile?.router,
    DEFAULT_DEPLOY_CONFIG.workers.router,
  ),
  api: pickRequired(
    overrides?.api,
    "MANIFOLD_API_NAME",
    fromFile?.api,
    DEFAULT_DEPLOY_CONFIG.workers.api,
  ),
  admin: pickRequired(
    overrides?.admin,
    "MANIFOLD_ADMIN_NAME",
    fromFile?.admin,
    DEFAULT_DEPLOY_CONFIG.workers.admin,
  ),
  docs: pickRequired(
    overrides?.docs,
    "MANIFOLD_DOCS_NAME",
    fromFile?.docs,
    DEFAULT_DEPLOY_CONFIG.workers.docs,
  ),
  docsAssets: pickRequired(
    overrides?.docsAssets,
    "MANIFOLD_DOCS_ASSETS_NAME",
    fromFile?.docsAssets,
    DEFAULT_DEPLOY_CONFIG.workers.docsAssets,
  ),
});

const resolveHistoryAuthor = (
  overrides: Partial<HistoryAuthorConfig> | undefined,
  fromFile: DeployFile["historyAuthor"],
  domain: string | undefined,
): HistoryAuthorConfig => {
  const defaultEmail =
    domain !== undefined ? `registry@${domain}` : DEFAULT_DEPLOY_CONFIG.historyAuthor.email;

  return {
    name: pickRequired(
      overrides?.name,
      "MANIFOLD_HISTORY_AUTHOR_NAME",
      fromFile?.name,
      DEFAULT_DEPLOY_CONFIG.historyAuthor.name,
    ),
    email: pickRequired(
      overrides?.email,
      "MANIFOLD_HISTORY_AUTHOR_EMAIL",
      fromFile?.email,
      defaultEmail,
    ),
  };
};

const resolveAccess = (
  overrides: Partial<AccessConfig> | undefined,
  fromFile: DeployFile["access"],
): AccessConfig => ({
  issuer: pickOptional(
    overrides !== undefined && "issuer" in overrides,
    overrides?.issuer,
    "MANIFOLD_ACCESS_ISSUER",
    fromFile?.issuer,
  ),
  audience: pickOptional(
    overrides !== undefined && "audience" in overrides,
    overrides?.audience,
    "MANIFOLD_ACCESS_AUDIENCE",
    fromFile?.audience,
  ),
  cookieDomain: pickOptional(
    overrides !== undefined && "cookieDomain" in overrides,
    overrides?.cookieDomain,
    "MANIFOLD_ACCESS_COOKIE_DOMAIN",
    fromFile?.cookieDomain,
  ),
});

const resolveAniList = (
  overrides: Partial<AniListConfig> | undefined,
  fromFile: DeployFile["anilist"],
): AniListConfig => ({
  trackerClientId: pickOptional(
    overrides !== undefined && "trackerClientId" in overrides,
    overrides?.trackerClientId,
    "MANIFOLD_ANILIST_TRACKER_CLIENT_ID",
    fromFile?.trackerClientId,
  ),
  adminClientId: pickOptional(
    overrides !== undefined && "adminClientId" in overrides,
    overrides?.adminClientId,
    "MANIFOLD_ANILIST_ADMIN_CLIENT_ID",
    fromFile?.adminClientId,
  ),
});

const resolveSecretsStore = (
  overrides: Partial<SecretsStoreConfig> | undefined,
  fromFile: DeployFile["secretsStore"],
): SecretsStoreConfig => ({
  apiToken: overrides?.apiToken ?? fromFile?.apiToken ?? DEFAULT_SECRETS_STORE.apiToken,
  oauthTokenEncryptionSecret:
    overrides?.oauthTokenEncryptionSecret ??
    fromFile?.oauthTokenEncryptionSecret ??
    DEFAULT_SECRETS_STORE.oauthTokenEncryptionSecret,
  oauthRedirectBaseUrl:
    overrides?.oauthRedirectBaseUrl ??
    fromFile?.oauthRedirectBaseUrl ??
    DEFAULT_SECRETS_STORE.oauthRedirectBaseUrl,
  githubClientId:
    overrides?.githubClientId ?? fromFile?.githubClientId ?? DEFAULT_SECRETS_STORE.githubClientId,
  githubClientSecret:
    overrides?.githubClientSecret ??
    fromFile?.githubClientSecret ??
    DEFAULT_SECRETS_STORE.githubClientSecret,
  githubAllowedUserId:
    overrides?.githubAllowedUserId ??
    fromFile?.githubAllowedUserId ??
    DEFAULT_SECRETS_STORE.githubAllowedUserId,
  anilistClientId:
    overrides?.anilistClientId ??
    fromFile?.anilistClientId ??
    DEFAULT_SECRETS_STORE.anilistClientId,
  anilistClientSecret:
    overrides?.anilistClientSecret ??
    fromFile?.anilistClientSecret ??
    DEFAULT_SECRETS_STORE.anilistClientSecret,
  malClientId: overrides?.malClientId ?? fromFile?.malClientId ?? DEFAULT_SECRETS_STORE.malClientId,
  malClientSecret:
    overrides?.malClientSecret ??
    fromFile?.malClientSecret ??
    DEFAULT_SECRETS_STORE.malClientSecret,
  mangadexClientId:
    overrides?.mangadexClientId ??
    fromFile?.mangadexClientId ??
    DEFAULT_SECRETS_STORE.mangadexClientId,
  mangadexClientSecret:
    overrides?.mangadexClientSecret ??
    fromFile?.mangadexClientSecret ??
    DEFAULT_SECRETS_STORE.mangadexClientSecret,
  mangadexUsername:
    overrides?.mangadexUsername ??
    fromFile?.mangadexUsername ??
    DEFAULT_SECRETS_STORE.mangadexUsername,
  mangadexPassword:
    overrides?.mangadexPassword ??
    fromFile?.mangadexPassword ??
    DEFAULT_SECRETS_STORE.mangadexPassword,
});

/**
 * Resolve deployment naming, domain, feature toggles, Access, AniList, and
 * Secrets Store bindings.
 *
 * Precedence: overrides → env → config file → defaults. A missing explicit
 * `configPath` throws; a missing `MANIFOLD_DEPLOY_CONFIG` file warns and falls
 * back to env and defaults.
 */
export const loadDeployConfig = (options?: {
  readonly configPath?: string;
  readonly overrides?: DeployOverrides;
}): DeployConfig => {
  const configPath = discoverConfigPath(options?.configPath);

  const fromFile =
    configPath === undefined
      ? undefined
      : parseDeployFile(readFileSync(configPath, "utf8"), configPath);

  const overrides = options?.overrides;

  const domain = pickOptional(
    overrides !== undefined && "domain" in overrides,
    overrides?.domain,
    "MANIFOLD_DOMAIN",
    fromFile?.domain,
  );

  return {
    stackName: pickRequired(
      overrides?.stackName,
      "MANIFOLD_STACK_NAME",
      fromFile?.stackName,
      DEFAULT_DEPLOY_CONFIG.stackName,
    ),
    domain,
    docs:
      overrides?.docs ??
      envBoolean("MANIFOLD_DEPLOY_DOCS") ??
      fromFile?.docs ??
      DEFAULT_DEPLOY_CONFIG.docs,
    admin:
      overrides?.admin ??
      envBoolean("MANIFOLD_DEPLOY_ADMIN") ??
      fromFile?.admin ??
      DEFAULT_DEPLOY_CONFIG.admin,
    backupsBucket: pickRequired(
      overrides?.backupsBucket,
      "MANIFOLD_BACKUPS_BUCKET",
      fromFile?.backupsBucket,
      DEFAULT_DEPLOY_CONFIG.backupsBucket,
    ),
    historyNamespace: pickRequired(
      overrides?.historyNamespace,
      "MANIFOLD_HISTORY_NAMESPACE",
      fromFile?.historyNamespace,
      DEFAULT_DEPLOY_CONFIG.historyNamespace,
    ),
    historyAuthor: resolveHistoryAuthor(overrides?.historyAuthor, fromFile?.historyAuthor, domain),
    vectorIndex: pickRequired(
      overrides?.vectorIndex,
      "MANIFOLD_VECTOR_INDEX",
      fromFile?.vectorIndex,
      DEFAULT_DEPLOY_CONFIG.vectorIndex,
    ),
    blocklistKv: pickRequired(
      overrides?.blocklistKv,
      "MANIFOLD_BLOCKLIST_KV",
      fromFile?.blocklistKv,
      DEFAULT_DEPLOY_CONFIG.blocklistKv,
    ),
    workers: resolveWorkers(overrides?.workers, fromFile?.workers),
    access: resolveAccess(overrides?.access, fromFile?.access),
    anilist: resolveAniList(overrides?.anilist, fromFile?.anilist),
    secretsStore: resolveSecretsStore(overrides?.secretsStore, fromFile?.secretsStore),
    configPath,
  };
};

export const deployConfigToEnv = (config: DeployConfig): DeployConfigEnv => ({
  MANIFOLD_STACK_NAME: config.stackName,
  MANIFOLD_DOMAIN: config.domain ?? "",
  MANIFOLD_DEPLOY_DOCS: config.docs ? "1" : "0",
  MANIFOLD_DEPLOY_ADMIN: config.admin ? "1" : "0",
  MANIFOLD_BACKUPS_BUCKET: config.backupsBucket,
  MANIFOLD_HISTORY_NAMESPACE: config.historyNamespace,
  MANIFOLD_VECTOR_INDEX: config.vectorIndex,
  MANIFOLD_BLOCKLIST_KV: config.blocklistKv,
  MANIFOLD_ROUTER_NAME: config.workers.router,
  MANIFOLD_API_NAME: config.workers.api,
  MANIFOLD_ADMIN_NAME: config.workers.admin,
  MANIFOLD_DOCS_NAME: config.workers.docs,
  MANIFOLD_DOCS_ASSETS_NAME: config.workers.docsAssets,
  MANIFOLD_ACCESS_ISSUER: config.access.issuer ?? "",
  MANIFOLD_ACCESS_AUDIENCE: config.access.audience ?? "",
  MANIFOLD_ACCESS_COOKIE_DOMAIN: config.access.cookieDomain ?? "",
  MANIFOLD_ANILIST_TRACKER_CLIENT_ID: config.anilist.trackerClientId ?? "",
  MANIFOLD_ANILIST_ADMIN_CLIENT_ID: config.anilist.adminClientId ?? "",
  MANIFOLD_DEPLOY_CONFIG: config.configPath ?? "",
});

/** Worker binding name → Secrets Store secret name pairs for `ManifoldApi`. */
export const syncSecretBindings = (
  secretsStore: SecretsStoreConfig,
): ReadonlyArray<{ readonly bindingName: string; readonly secretName: string }> => [
  { bindingName: "MANIFOLD_TOKEN", secretName: secretsStore.apiToken },
  {
    bindingName: "MANIFOLD_OAUTH_TOKEN_ENCRYPTION_SECRET",
    secretName: secretsStore.oauthTokenEncryptionSecret,
  },
  {
    bindingName: "MANIFOLD_OAUTH_REDIRECT_BASE_URL",
    secretName: secretsStore.oauthRedirectBaseUrl,
  },
  { bindingName: "MANIFOLD_GITHUB_CLIENT_ID", secretName: secretsStore.githubClientId },
  { bindingName: "MANIFOLD_GITHUB_CLIENT_SECRET", secretName: secretsStore.githubClientSecret },
  { bindingName: "MANIFOLD_GITHUB_ALLOWED_USER_ID", secretName: secretsStore.githubAllowedUserId },
  { bindingName: "MANIFOLD_ANILIST_CLIENT_ID", secretName: secretsStore.anilistClientId },
  { bindingName: "MANIFOLD_ANILIST_CLIENT_SECRET", secretName: secretsStore.anilistClientSecret },
  { bindingName: "MANIFOLD_MAL_CLIENT_ID", secretName: secretsStore.malClientId },
  { bindingName: "MANIFOLD_MAL_CLIENT_SECRET", secretName: secretsStore.malClientSecret },
  { bindingName: "MANIFOLD_MANGADEX_CLIENT_ID", secretName: secretsStore.mangadexClientId },
  { bindingName: "MANIFOLD_MANGADEX_CLIENT_SECRET", secretName: secretsStore.mangadexClientSecret },
  { bindingName: "MANIFOLD_MANGADEX_USERNAME", secretName: secretsStore.mangadexUsername },
  { bindingName: "MANIFOLD_MANGADEX_PASSWORD", secretName: secretsStore.mangadexPassword },
];
