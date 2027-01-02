import type {
  AuthConnection,
  AuthProvider,
  CompleteOpsInput,
  IngestCandidateInput,
  ListEvent,
  ListState,
  MangaDexLibraryItem,
  MangaDexLibrarySummary,
  MangaDexTitleRefresh,
  NukeEntryInput,
  OpsSummary,
  OAuthProvider,
  ReadingProgress,
  RecordReadInput,
  RegistryEntry,
  RegistryBackupMetadata,
  RegistryListEntry,
  ReadingTelemetry,
  RegistrySummary,
  ResolveEntryInput,
  SetListStateInput,
  SetMangaDexStatusInput,
  SetProviderLinkInput,
  SyncOp,
  UpsertEntryInput,
} from "./domain";
import type { MangaDexChapter, MangaDexPaged } from "@manifold/mangadex";
import type { AiModels, SecretsStoreSecret, VectorizeIndex } from "@cloudflare/workers-types";
import type { MANGADEX_EMBEDDING_MODEL } from "./mangadex-match";
import type { MangaDexEntryStat } from "./mangadex-stats";
import type { OAuthStart } from "./oauth";
import type { RegistryHistoryFile } from "./registry-history";
import type {
  ManifoldOAuthAuthorizationInput,
  ManifoldOAuthRedirect,
  ManifoldOAuthTokenInput,
  ManifoldOAuthTokenResponse,
} from "./manifold-sync/manifold-oauth";
import type {
  DeviceApprovalResult,
  DeviceApprovalStart,
  DeviceAuthorizationResponse,
  DeviceGrantStatus,
  DevicePollResult,
} from "./manifold-sync/device-grant";

export type { RegistryListEntry };

export interface ManifoldSyncStub {
  createManifoldOAuthAuthorization(
    input: ManifoldOAuthAuthorizationInput,
  ): Promise<{ readonly authorizationUrl: string }>;
  completeGithubOAuth(state: string, code?: string, error?: string): Promise<ManifoldOAuthRedirect>;
  exchangeManifoldOAuthToken(input: ManifoldOAuthTokenInput): Promise<ManifoldOAuthTokenResponse>;
  startDeviceAuthorization(clientId: string): Promise<DeviceAuthorizationResponse | undefined>;
  lookupDeviceGrant(userCode: string): Promise<DeviceGrantStatus>;
  beginDeviceApproval(userCode: string): Promise<DeviceApprovalStart>;
  denyDeviceGrant(userCode: string): Promise<DeviceGrantStatus>;
  completeDeviceGithub(
    providerState: string,
    browserBinding?: string,
    code?: string,
    error?: string,
  ): Promise<DeviceApprovalResult>;
  pollDeviceToken(clientId: string, deviceCode: string): Promise<DevicePollResult>;
  authorizeManifoldAccessToken(accessToken: string): Promise<boolean>;
  revokeManifoldSession(token: string): Promise<void>;
  createOAuthSession(
    provider: OAuthProvider,
    redirectUri: string,
    returnPath?: string,
  ): Promise<OAuthStart>;
  completeOAuthSession(
    provider: OAuthProvider,
    state: string,
    code: string,
  ): Promise<AuthConnection & { readonly returnPath?: string }>;
  cancelOAuthSession(
    provider: OAuthProvider,
    state: string,
  ): Promise<{ readonly returnPath?: string }>;
  loginMangaDex(): Promise<AuthConnection>;
  importAuthToken(
    provider: AuthProvider,
    accessToken: string,
    expiresIn?: number,
  ): Promise<AuthConnection>;
  listAuthConnections(): Promise<readonly AuthConnection[]>;
  getAuthConnection(provider: AuthProvider): Promise<AuthConnection>;
  disconnectAuth(provider: AuthProvider): Promise<void>;
  getAuthAccessToken(provider: AuthProvider): Promise<string>;
  upsertEntry(input: UpsertEntryInput): Promise<RegistryEntry>;
  listEntries(): Promise<readonly RegistryEntry[]>;
  getEntry(entryId: string): Promise<RegistryEntry | undefined>;
  linkProvider(entryId: string, input: SetProviderLinkInput): Promise<RegistryEntry>;
  getProgress(entryId: string): Promise<ReadingProgress | undefined>;
  recordRead(entryId: string, input: RecordReadInput): Promise<ReadingProgress>;
  listPendingSync(): Promise<readonly SyncOp[]>;
  retryFailedSync(): Promise<{ retried: number }>;
  backfillMangaDexShelf(): Promise<{ enqueued: number }>;
  mangaDexLibrary(status?: string, refresh?: boolean): Promise<readonly MangaDexLibraryItem[]>;
  refreshMangaDexTitle(mangaDexId: string): Promise<MangaDexTitleRefresh>;
  mangaDexLibrarySummary(): Promise<MangaDexLibrarySummary>;
  mangaDexCurrentUser(): Promise<{ id: string; name?: string }>;
  mangaDexReadMarkers(mangaDexId: string): Promise<readonly string[]>;
  mangaDexFeed(limit: number, offset: number): Promise<MangaDexPaged<MangaDexChapter>>;
  mangaDexStats(mangaDexIds: readonly string[]): Promise<Record<string, MangaDexEntryStat>>;
  setMangaDexStatus(mangaDexId: string, input: SetMangaDexStatusInput): Promise<void>;
  entryByProvider(provider: string, externalId: string): Promise<RegistryEntry | undefined>;
  resolveEntry(input: ResolveEntryInput): Promise<RegistryEntry>;
  resolveEntries(
    input: readonly ResolveEntryInput[] | ResolveEntryInput,
  ): Promise<readonly RegistryEntry[]>;
  ingestCandidate(input: IngestCandidateInput): Promise<RegistryEntry>;
  searchRegistry(query: string, limit?: number): Promise<readonly RegistryEntry[]>;
  listRegistry(limit?: number, offset?: number): Promise<readonly RegistryListEntry[]>;
  getRegistryEntry(entryId: string): Promise<RegistryListEntry | undefined>;
  registrySummary(): Promise<RegistrySummary>;
  readingTelemetry(): Promise<ReadingTelemetry>;
  compactReadBursts(): Promise<{ readonly bursts: number; readonly reads: number }>;
  unlinkProvider(entryId: string, provider: string): Promise<RegistryEntry>;
  setListState(entryId: string, input: SetListStateInput): Promise<ListState>;
  getListState(entryId: string): Promise<ListState | undefined>;
  nukeEntry(entryId: string, input: NukeEntryInput): Promise<ListState | undefined>;
  listEvents(
    entryId: string | undefined,
    limit?: number,
  ): Promise<{ readonly events: readonly ListEvent[]; readonly total: number }>;
  pendingAniListOps(limit?: number): Promise<readonly SyncOp[]>;
  completeOps(input: CompleteOpsInput): Promise<{ updated: number }>;
  retryOp(opId: string): Promise<SyncOp | undefined>;
  listOps(
    state?: string,
    target?: string,
    limit?: number,
  ): Promise<{ readonly ops: readonly SyncOp[]; readonly total: number }>;
  opsSummary(): Promise<OpsSummary>;
  backupRegistry(): Promise<RegistryBackupMetadata>;
  registryHistoryFiles(): Promise<readonly RegistryHistoryFile[]>;
  listBackups(): Promise<readonly RegistryBackupMetadata[]>;
  restoreBackup(key: string): Promise<RegistryBackupMetadata>;
  resumeRegistrySync(): Promise<void>;
}

/** Worker binding that may be a plain string (local dev) or a Secrets Store secret. */
export type RuntimeSecret = string | SecretsStoreSecret;

type EmbeddingModel = AiModels[typeof MANGADEX_EMBEDDING_MODEL];

/** Workers AI surface Manifold calls: default `run` on the embedding model. `Ai` satisfies it. */
export interface EmbeddingAi {
  run(
    model: typeof MANGADEX_EMBEDDING_MODEL,
    inputs: EmbeddingModel["inputs"],
  ): Promise<EmbeddingModel["postProcessedOutputs"]>;
}

/** Vectorize surface Manifold calls. `VectorizeIndex` satisfies it. */
export type MangaDexVectorIndex = Pick<VectorizeIndex, "query" | "upsert">;

export interface Env {
  AI: EmbeddingAi;
  MANGADEX_INDEX: MangaDexVectorIndex;
  REGISTRY_BACKUPS?: R2Bucket;
  /** Artifacts namespace holding the `registry` history repo. */
  REGISTRY_HISTORY?: Artifacts;
  MANIFOLD_SYNC: {
    getByName(name: string): ManifoldSyncStub;
  };
  ENVIRONMENT: string;
  PUBLIC_HOSTNAME?: string;
  REGISTRY_HISTORY_AUTHOR_NAME?: string;
  REGISTRY_HISTORY_AUTHOR_EMAIL?: string;
  ANILIST_TRACKER_CLIENT_ID?: string;
  MANIFOLD_OAUTH_REDIRECT_BASE_URL: RuntimeSecret;
  MANIFOLD_GITHUB_CLIENT_ID: RuntimeSecret;
  MANIFOLD_GITHUB_ALLOWED_USER_ID: RuntimeSecret;
  MANIFOLD_ANILIST_CLIENT_ID: RuntimeSecret;
  MANIFOLD_MAL_CLIENT_ID: RuntimeSecret;
  MANIFOLD_MANGADEX_CLIENT_ID: RuntimeSecret;
  MANIFOLD_TOKEN: RuntimeSecret;
  MANIFOLD_OAUTH_TOKEN_ENCRYPTION_SECRET: RuntimeSecret;
  MANIFOLD_GITHUB_CLIENT_SECRET: RuntimeSecret;
  MANIFOLD_ANILIST_CLIENT_SECRET: RuntimeSecret;
  MANIFOLD_MAL_CLIENT_SECRET: RuntimeSecret;
  MANIFOLD_MANGADEX_CLIENT_SECRET: RuntimeSecret;
  MANIFOLD_MANGADEX_USERNAME: RuntimeSecret;
  MANIFOLD_MANGADEX_PASSWORD: RuntimeSecret;
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
}
