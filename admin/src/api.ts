/**
 * The admin's JSON API under /admin/api, served by api-server.ts and called by the browser
 * through HttpApiClient. Client-safe: Schemas and endpoints only, no Worker code. Reads are GETs;
 * every write is a POST (or DELETE) whose payload is the input Schema from lib/registry-inputs.ts.
 */
import {
  AuthConnection,
  AuthConnectionsResponse,
  CanonicalSearchHit,
  ListEvent,
  ListState,
  ListStatus,
  MangaDexEntryStat,
  MangaDexLibraryItem,
  MangaDexMatchResult,
  MangaDexTitleRefresh,
  OkWithListStateResponse,
  OpsSummary,
  ReadingTelemetry,
  RegistryEntry,
  RegistryListEntry,
  RegistrySummary,
  SyncOp,
} from "@manifold/contract";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import {
  BindProviderInput,
  DisconnectAuthInput,
  ImportAniListTokenInput,
  LoadMangaDexStatsInput,
  LoadRegistryEntryInput,
  MatchMangaDexInput,
  RefreshMangaDexTitleInput,
  NukeEntryInput,
  RetryOpInput,
  SaveListStateInput,
  SearchMalInput,
  SetMangaDexStatusInput,
  UnlinkProviderInput,
} from "./lib/registry-inputs";

/**
 * Every endpoint fails with this: the personal API's or Cloudflare's message, or the admin's
 * own when a binding is missing. 502, since the admin only relays what is upstream of it.
 */
export const ApiFailure = Schema.TaggedStruct("ApiFailure", { error: Schema.String }).pipe(
  HttpApiSchema.status(502),
);
export type ApiFailure = typeof ApiFailure.Type;

const error = ApiFailure;

// ------------------------------------------------------------------
// Registry and operations
// ------------------------------------------------------------------

/** The whole registry, or what failed loading it. */
export const RegistryResult = Schema.Struct({
  entries: Schema.Array(RegistryListEntry),
  error: Schema.optional(Schema.String),
});
export type RegistryResult = typeof RegistryResult.Type;

/** One entry as the registry lists it, and its newest list events. */
export const RegistryEntryDetail = Schema.Struct({
  entry: RegistryListEntry,
  events: Schema.Array(ListEvent),
});
export type RegistryEntryDetail = typeof RegistryEntryDetail.Type;

/** Ops that failed at least once, newest first, and how many there are in all. */
export const OperationsResult = Schema.Struct({
  ops: Schema.Array(SyncOp),
  total: Schema.Finite,
  /** The outbox: every op by state, and the MangaDex shelf queue, which has no op rows. */
  summary: OpsSummary,
});
export type OperationsResult = typeof OperationsResult.Type;

export const Overview = Schema.Struct({
  registry: RegistrySummary,
  /** The outbox. */
  ops: OpsSummary,
  /** The newest failed ops, of `failedTotal`. */
  failed: Schema.Array(SyncOp),
  failedTotal: Schema.Finite,
});
export type Overview = typeof Overview.Type;

/** The Reading page: when chapters were read, and the active entries by list status. */
export const Reading = Schema.Struct({
  telemetry: ReadingTelemetry,
  statuses: Schema.Record(Schema.String, Schema.Finite),
});
export type Reading = typeof Reading.Type;

export class RegistryApi extends HttpApiGroup.make("registry").add(
  HttpApiEndpoint.get("list", "/admin/api/registry", { success: RegistryResult, error }),
  HttpApiEndpoint.get("overview", "/admin/api/overview", { success: Overview, error }),
  HttpApiEndpoint.get("reading", "/admin/api/reading", { success: Reading, error }),
  HttpApiEndpoint.get("entry", "/admin/api/registry/entry", {
    query: LoadRegistryEntryInput.fields,
    success: RegistryEntryDetail,
    error,
  }),
  HttpApiEndpoint.get("searchMal", "/admin/api/registry/search/mal", {
    query: SearchMalInput.fields,
    success: Schema.Array(CanonicalSearchHit),
    error,
  }),
  HttpApiEndpoint.post("matchMangaDex", "/admin/api/registry/match/mangadex", {
    payload: MatchMangaDexInput,
    success: MangaDexMatchResult,
    error,
  }),
  HttpApiEndpoint.post("saveListState", "/admin/api/registry/list-state", {
    payload: SaveListStateInput,
    success: ListState,
    error,
  }),
  HttpApiEndpoint.post("bind", "/admin/api/registry/bind", {
    payload: BindProviderInput,
    success: RegistryEntry,
    error,
  }),
  HttpApiEndpoint.post("unlink", "/admin/api/registry/unlink", {
    payload: UnlinkProviderInput,
    success: RegistryEntry,
    error,
  }),
  HttpApiEndpoint.post("nuke", "/admin/api/registry/nuke", {
    payload: NukeEntryInput,
    success: OkWithListStateResponse,
    error,
  }),
) {}

export class OperationsApi extends HttpApiGroup.make("operations").add(
  HttpApiEndpoint.get("list", "/admin/api/operations", { success: OperationsResult, error }),
  HttpApiEndpoint.post("retry", "/admin/api/operations/retry", {
    payload: RetryOpInput,
    success: SyncOp,
    error,
  }),
) {}

// ------------------------------------------------------------------
// MangaDex library
// ------------------------------------------------------------------

export class MangaDexApi extends HttpApiGroup.make("mangadex").add(
  HttpApiEndpoint.get("library", "/admin/api/mangadex/library", {
    query: { status: Schema.optional(ListStatus) },
    success: Schema.Array(MangaDexLibraryItem),
    error,
  }),
  HttpApiEndpoint.post("stats", "/admin/api/mangadex/stats", {
    payload: LoadMangaDexStatsInput,
    success: Schema.Record(Schema.String, MangaDexEntryStat),
    error,
  }),
  HttpApiEndpoint.post("setStatus", "/admin/api/mangadex/status", {
    payload: SetMangaDexStatusInput,
    error,
  }),
  /** The whole library read from MangaDex again: statuses, ratings, and titles it lacked. */
  HttpApiEndpoint.post("check", "/admin/api/mangadex/library/check", {
    success: Schema.Array(MangaDexLibraryItem),
    error,
  }),
  HttpApiEndpoint.post("refreshTitle", "/admin/api/mangadex/title", {
    payload: RefreshMangaDexTitleInput,
    success: MangaDexTitleRefresh,
    error,
  }),
) {}

// ------------------------------------------------------------------
// Upstream auth connections
// ------------------------------------------------------------------

export class AuthApi extends HttpApiGroup.make("auth").add(
  HttpApiEndpoint.get("list", "/admin/api/auth", { success: AuthConnectionsResponse, error }),
  HttpApiEndpoint.post("loginMangaDex", "/admin/api/auth/mangadex/login", {
    success: AuthConnection,
    error,
  }),
  HttpApiEndpoint.post("startMal", "/admin/api/auth/mal/start", {
    success: Schema.Struct({ authorizationUrl: Schema.String }),
    error,
  }),
  HttpApiEndpoint.post("importAniList", "/admin/api/auth/anilist/token", {
    payload: ImportAniListTokenInput,
    success: AuthConnection,
    error,
  }),
  HttpApiEndpoint.post("disconnect", "/admin/api/auth/disconnect", {
    payload: DisconnectAuthInput,
    success: AuthConnection,
    error,
  }),
) {}

export class AdminApi extends HttpApi.make("admin").add(
  RegistryApi,
  OperationsApi,
  MangaDexApi,
  AuthApi,
) {}
