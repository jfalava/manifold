import { epochMillisNow } from "./effect-host";
import { ListStatus, RegistryProvider } from "@manifold/contract";
import { isFiniteNumber, isJsonObject } from "@manifold/json";
import type { JsonObject } from "@manifold/json";
import { parseJsonText } from "@manifold/json/text";
import { Schema } from "effect";
import type {
  RegistryEntry,
  ListEvent,
  ListState,
  OpKind,
  OpOrigin,
  OpState,
  OpTarget,
  OAuthProvider,
  AuthProvider,
  ProviderLink,
  ReadingProgress,
  SyncOp,
} from "./domain";

export interface EntryRow extends Record<string, SqlStorageValue> {
  id: string;
  provider: RegistryEntry["provider"];
  provider_id: string;
  title: string;
  created_at: number;
  updated_at: number;
  tombstoned_at: number | null;
}

export interface ProviderRow extends Record<string, SqlStorageValue> {
  provider: ProviderLink["provider"];
  external_id: string;
  title: string | null;
  source_name: string | null;
  updated_at: number;
}

export interface ProgressRow extends Record<string, SqlStorageValue> {
  entry_id: string;
  chapter_key: string;
  chapter_number: number | null;
  volume_number: number | null;
  provider: NonNullable<ReadingProgress["provider"]> | null;
  source_chapter_id: string | null;
  read_at: number;
  version: number;
}

export interface OpRow extends Record<string, SqlStorageValue> {
  id: number;
  op_id: string;
  target: OpTarget;
  kind: OpKind;
  origin: OpOrigin;
  payload: string;
  state: OpState;
  attempts: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface ListStateRow extends Record<string, SqlStorageValue> {
  entry_id: string;
  status: string | null;
  score: number | null;
  notes: string | null;
  started_at: string | null;
  completed_at: string | null;
  volume_progress: number | null;
  media_list_entry_id: number | null;
  updated_at: number;
}

export interface ListEventRow extends Record<string, SqlStorageValue> {
  id: number;
  entry_id: string;
  kind: string;
  origin: OpOrigin;
  detail: string | null;
  created_at: number;
}

export interface OAuthSessionRow extends Record<string, SqlStorageValue> {
  provider: OAuthProvider;
  state: string;
  code_verifier: string | null;
  redirect_uri: string;
  return_path: string | null;
  created_at: number;
}

export interface OAuthTokenRow extends Record<string, SqlStorageValue> {
  provider: AuthProvider;
  access_token: string;
  refresh_token: string | null;
  token_type: string;
  expires_at: number | null;
  scope: string | null;
  updated_at: number;
}

export interface ManifoldOAuthRequestRow extends Record<string, SqlStorageValue> {
  provider_state: string;
  client_id: string;
  redirect_uri: string;
  outer_state: string;
  code_challenge: string;
  provider_code_verifier: string;
  created_at: number;
}

export interface ManifoldOAuthCodeRow extends Record<string, SqlStorageValue> {
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  subject: string;
  created_at: number;
  expires_at: number;
}

export interface ManifoldDeviceGrantRow extends Record<string, SqlStorageValue> {
  device_code_hash: string;
  user_code: string;
  client_id: string;
  status: string;
  subject: string | null;
  provider_state: string | null;
  provider_code_verifier: string | null;
  browser_binding_hash: string | null;
  interval_seconds: number;
  last_polled_at: number | null;
  created_at: number;
  expires_at: number;
}

export interface ManifoldSessionRow extends Record<string, SqlStorageValue> {
  access_token_hash: string;
  refresh_token_hash: string;
  subject: string;
  access_expires_at: number;
  refresh_expires_at: number;
  created_at: number;
  updated_at: number;
  revoked_at: number | null;
}

const parseStoredJsonObject = (text: string): JsonObject => {
  const parsed = parseJsonText(text);

  return isJsonObject(parsed) ? parsed : { raw: text };
};

export const toProgress = (row: ProgressRow): ReadingProgress => ({
  entryId: row.entry_id,
  chapterKey: row.chapter_key,
  ...(!(row.chapter_number === null) && { chapterNumber: row.chapter_number }),
  ...(!(row.volume_number === null) && { volumeNumber: row.volume_number }),
  ...(!(row.provider === null) && { provider: row.provider }),
  ...(!(row.source_chapter_id === null) && { sourceChapterId: row.source_chapter_id }),
  readAt: row.read_at,
  version: row.version,
});

/**
 * Reading progress means the furthest known chapter, not the most recently
 * tapped chapter. Paperback can deliver a newly marked batch out of chapter
 * order, and rereading an older chapter must not move progress backwards.
 */
export const shouldAdvanceProgress = (
  current: Pick<ProgressRow, "chapter_number" | "read_at"> | undefined,
  chapterNumber: number | undefined,
  readAt: number,
): boolean => {
  if (!current) {
    return true;
  }

  if (chapterNumber === undefined) {
    return current.chapter_number === null && readAt >= current.read_at;
  }

  if (current.chapter_number === null) {
    return true;
  }

  return (
    chapterNumber > current.chapter_number ||
    (chapterNumber === current.chapter_number && readAt >= current.read_at)
  );
};

export const toOp = (row: OpRow): SyncOp => ({
  id: row.id,
  opId: row.op_id,
  target: row.target,
  kind: row.kind,
  origin: row.origin,
  payload: parseStoredJsonObject(row.payload),
  state: row.state,
  attempts: row.attempts,
  ...(!(row.last_error === null) && { lastError: row.last_error }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const isListStatus = Schema.is(ListStatus);

export const toListState = (row: ListStateRow): ListState => ({
  entryId: row.entry_id,
  ...(isListStatus(row.status) && { status: row.status }),
  ...(!(row.score === null) && { score: row.score }),
  ...(!(row.notes === null) && { notes: row.notes }),
  ...(!(row.started_at === null) && { startedAt: row.started_at }),
  ...(!(row.completed_at === null) && { completedAt: row.completed_at }),
  ...(!(row.volume_progress === null) && { volumeProgress: row.volume_progress }),
  ...(!(row.media_list_entry_id === null) && { mediaListEntryId: row.media_list_entry_id }),
  updatedAt: row.updated_at,
});

export const toListEvent = (row: ListEventRow): ListEvent => ({
  id: row.id,
  entryId: row.entry_id,
  kind: row.kind,
  origin: row.origin,
  ...(row.detail && { detail: parseStoredJsonObject(row.detail) }),
  createdAt: row.created_at,
});

const CANONICAL_PROVIDERS: ReadonlySet<string> = new Set(["anilist", "mal", "local"]);

const isRegistryProvider = Schema.is(RegistryProvider);

const isCanonicalProvider = (provider: string): provider is RegistryEntry["provider"] =>
  CANONICAL_PROVIDERS.has(provider);

const nonEmpty = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : undefined;
};

const finiteMs = (value: number | null | undefined, fallback: number): number =>
  isFiniteNumber(value) ? value : fallback;

/** Durable row as read back: historical data may hold a provider outside the current union. */
export type StoredProviderRow<Row> = {
  [Key in keyof Row]: Key extends "provider" ? string : Row[Key];
};

/**
 * Build a wire-safe RegistryEntry from durable rows.
 * Drops corrupt provider links and coerces empty required strings so response
 * encode never 500s on historical DO data (empty external_id, bad provider, …).
 */
export const toRegistryEntry = (
  row: StoredProviderRow<EntryRow>,
  providerRows: readonly StoredProviderRow<ProviderRow>[],
): RegistryEntry => {
  const nowMs = epochMillisNow();
  const providers: ProviderLink[] = [];

  for (const link of providerRows) {
    if (!isRegistryProvider(link.provider)) {
      continue;
    }

    const externalId = nonEmpty(link.external_id);

    if (!externalId) {
      continue;
    }

    const title = nonEmpty(link.title);
    const sourceName = nonEmpty(link.source_name);
    providers.push({
      provider: link.provider,
      externalId,
      ...(title !== undefined && { title }),
      ...(sourceName !== undefined && { sourceName }),
      updatedAt: finiteMs(link.updated_at, nowMs),
    });
  }

  const provider: RegistryEntry["provider"] = isCanonicalProvider(row.provider)
    ? row.provider
    : "local";

  const providerId = nonEmpty(row.provider_id) ?? row.id;
  const title = nonEmpty(row.title) ?? providerId;

  return {
    id: nonEmpty(row.id) ?? row.id,
    provider,
    providerId,
    title,
    createdAt: finiteMs(row.created_at, nowMs),
    updatedAt: finiteMs(row.updated_at, nowMs),
    providers,
  };
};
