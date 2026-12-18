import { Effect, Schema } from "effect";
import {
  CanonicalIdentity,
  ErrorBody,
  IngestCandidateInput,
  SetProviderLinkInput,
  ListState,
  ListStateResponse,
  NukeEntryInput,
  OkWithListStateResponse,
  ProgressResponse,
  ReadingProgress,
  RecordReadInput,
  RegistryEntriesResponse,
  RegistryEntry,
  RegistryHistoryResponse,
  RegistryListEntry,
  RegistryListResponse,
  RegistryProvider,
  ReadingTelemetryResponse,
  RegistrySummaryResponse,
  EventsListResponse,
  SetListStateInput,
  UpsertEntryInput,
} from "@manifold/contract";
import { jsonEncoded, boundedInteger, parseJson, routeId, tryPromise } from "../http";
import type { RouteContext, RouteEffect } from "../http";
import { getRegistryCanonical } from "../canonical";
import { epochMillisNow } from "../effect-host";
import { exportRegistryHistory } from "../registry-history";

export const handleRegistry = (ctx: RouteContext): RouteEffect =>
  Effect.gen(function* () {
    const { path, request, env, url } = ctx;

    if (
      path[0] === "v1" &&
      path[1] === "registry" &&
      path.length === 2 &&
      request.method === "GET"
    ) {
      const sync = env.MANIFOLD_SYNC.getByName("default");
      const limit = boundedInteger(url.searchParams.get("limit"), 500, 1, 5000);
      const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 1_000_000);

      return jsonEncoded(RegistryListResponse, {
        entries: yield* tryPromise(() => sync.listRegistry(limit, offset)),
      });
    }

    if (
      path[0] === "v1" &&
      path[1] === "registry" &&
      path[2] === "history" &&
      path.length === 3 &&
      request.method === "POST"
    ) {
      return jsonEncoded(RegistryHistoryResponse, {
        history: yield* tryPromise(() => exportRegistryHistory(env, epochMillisNow())),
      });
    }

    if (
      path[0] === "v1" &&
      path[1] === "registry" &&
      path[2] === "search" &&
      path.length === 3 &&
      request.method === "GET"
    ) {
      const query = url.searchParams.get("q")?.trim() ?? "";

      if (!query) {
        return jsonEncoded(ErrorBody, { error: "Query parameter q is required" }, 400);
      }

      const sync = env.MANIFOLD_SYNC.getByName("default");
      const limit = boundedInteger(url.searchParams.get("limit"), 25, 1, 50);

      return jsonEncoded(RegistryEntriesResponse, {
        entries: yield* tryPromise(() => sync.searchRegistry(query, limit)),
      });
    }

    if (
      path[0] === "v1" &&
      path[1] === "registry" &&
      path[2] === "ingest" &&
      path.length === 3 &&
      request.method === "POST"
    ) {
      const sync = env.MANIFOLD_SYNC.getByName("default");
      const raw = yield* parseJson(request);
      const input = yield* Schema.decodeUnknownEffect(IngestCandidateInput)(raw);

      return jsonEncoded(RegistryEntry, yield* tryPromise(() => sync.ingestCandidate(input)));
    }

    if (
      path[0] === "v1" &&
      path[1] === "registry" &&
      path.length === 3 &&
      path[2] === "summary" &&
      request.method === "GET"
    ) {
      const sync = env.MANIFOLD_SYNC.getByName("default");

      return jsonEncoded(RegistrySummaryResponse, {
        summary: yield* tryPromise(() => sync.registrySummary()),
      });
    }

    if (
      path[0] === "v1" &&
      path[1] === "reading" &&
      path.length === 2 &&
      request.method === "GET"
    ) {
      const sync = env.MANIFOLD_SYNC.getByName("default");

      return jsonEncoded(ReadingTelemetryResponse, {
        telemetry: yield* tryPromise(() => sync.readingTelemetry()),
      });
    }

    if (path[0] === "v1" && path[1] === "events" && path.length === 2 && request.method === "GET") {
      const sync = env.MANIFOLD_SYNC.getByName("default");

      return jsonEncoded(
        EventsListResponse,
        yield* tryPromise(() =>
          sync.listEvents(
            url.searchParams.get("entryId") ?? undefined,
            boundedInteger(url.searchParams.get("limit"), 100, 1, 500),
          ),
        ),
      );
    }

    if (path[0] !== "v1" || path[1] !== "entries") {
      return null;
    }

    const sync = env.MANIFOLD_SYNC.getByName("default");

    if (path.length === 2 && request.method === "GET") {
      return jsonEncoded(RegistryEntriesResponse, {
        entries: yield* tryPromise(() => sync.listEntries()),
      });
    }

    if (path.length === 2 && request.method === "POST") {
      const raw = yield* parseJson(request);
      const input = yield* Schema.decodeUnknownEffect(UpsertEntryInput)(raw);

      return jsonEncoded(RegistryEntry, yield* tryPromise(() => sync.upsertEntry(input)), 201);
    }

    if (path.length < 3) {
      return jsonEncoded(ErrorBody, { error: "Not found" }, 404);
    }

    const entryId = yield* routeId(path[2]);

    if (path[3] === "canonical" && path.length === 4 && request.method === "GET") {
      const entry = yield* tryPromise(() => sync.getEntry(entryId));

      return entry
        ? jsonEncoded(CanonicalIdentity, yield* tryPromise(() => getRegistryCanonical(env, entry)))
        : jsonEncoded(ErrorBody, { error: "Not found" }, 404);
    }

    if (path.length === 3 && request.method === "GET") {
      const entry = yield* tryPromise(() => sync.getEntry(entryId));

      return entry
        ? jsonEncoded(RegistryEntry, entry)
        : jsonEncoded(ErrorBody, { error: "Not found" }, 404);
    }

    if (path[3] === "detail" && path.length === 4 && request.method === "GET") {
      const entry = yield* tryPromise(() => sync.getRegistryEntry(entryId));

      return entry
        ? jsonEncoded(RegistryListEntry, entry)
        : jsonEncoded(ErrorBody, { error: "Not found" }, 404);
    }

    if (path[3] === "providers" && path.length === 4 && request.method === "POST") {
      const raw = yield* parseJson(request);
      const input = yield* Schema.decodeUnknownEffect(SetProviderLinkInput)(raw);

      return jsonEncoded(RegistryEntry, yield* tryPromise(() => sync.linkProvider(entryId, input)));
    }

    if (path[3] === "unlink" && path.length === 5 && request.method === "POST") {
      const provider = path[4];

      if (provider === undefined || !Schema.is(RegistryProvider)(provider)) {
        return jsonEncoded(ErrorBody, { error: "Unknown provider" }, 400);
      }

      return jsonEncoded(
        RegistryEntry,
        yield* tryPromise(() => sync.unlinkProvider(entryId, provider)),
      );
    }

    if (path[3] === "progress" && path.length === 4 && request.method === "GET") {
      const progress = yield* tryPromise(() => sync.getProgress(entryId));

      return jsonEncoded(ProgressResponse, { progress: progress ?? null });
    }

    if (path[3] === "read" && path.length === 4 && request.method === "POST") {
      const raw = yield* parseJson(request);
      const input = yield* Schema.decodeUnknownEffect(RecordReadInput)(raw);

      return jsonEncoded(ReadingProgress, yield* tryPromise(() => sync.recordRead(entryId, input)));
    }

    if (path[3] === "list-state" && path.length === 4 && request.method === "GET") {
      const state = yield* tryPromise(() => sync.getListState(entryId));

      return jsonEncoded(ListStateResponse, { state: state ?? null });
    }

    if (path[3] === "list-state" && path.length === 4 && request.method === "POST") {
      const raw = yield* parseJson(request);
      const input = yield* Schema.decodeUnknownEffect(SetListStateInput)(raw);

      return jsonEncoded(ListState, yield* tryPromise(() => sync.setListState(entryId, input)));
    }

    if (path[3] === "delete" && path.length === 4 && request.method === "POST") {
      const raw = yield* parseJson(request).pipe(Effect.orElseSucceed(() => ({})));
      const input = yield* Schema.decodeUnknownEffect(NukeEntryInput)(raw);
      const state = yield* tryPromise(() => sync.nukeEntry(entryId, input));

      return jsonEncoded(OkWithListStateResponse, { ok: true as const, ...(state && { state }) });
    }

    return jsonEncoded(ErrorBody, { error: "Not found" }, 404);
  });
