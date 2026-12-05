/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex; modifications Copyright © 2026 Jorge Fernando Álava. */
/* Last modified by Manifold on 2026-12-05. See ATTRIBUTIONS.md. */
// Bundled into the Paperback tracker, which stays as small as possible: the
// global JSON costs nothing, while @manifold/json/text adds Schema codecs.
/** @effect-diagnostics globalJson:off */

/** @effect-diagnostics globalConsole:off */
import { ContentRating } from "@paperback/types";
import type {
  ManagedCollection,
  ManagedCollectionChange,
  ManagedCollectionChangeFailure,
  ManagedCollectionItems,
  SourceManga,
} from "@paperback/types";

import { isFiniteNumber, isJsonArray, isJsonObject, isString } from "@manifold/json";
import type { MalBackupIdentity } from "@manifold/canonical";
import {
  ANILIST_SESSION_KEY,
  ANILIST_VIEWER_ID_KEY,
  configuredPersonalApi,
  deleteAniListEntry,
  errorMessage,
  fetchAniListLibrary,
  fetchAniListMediaListEntryIds,
  parseAniListReadingStatus,
  saveAniListStatus,
  safeImageUrl,
} from "@manifold/paperback-runtime";
import type {
  AniListLibraryItem,
  PersonalApiClient,
  AniListReadingStatus,
} from "@manifold/paperback-runtime";
import { Cause, Clock, Effect, Exit, Result } from "effect";
import { fromPromise, trackerError } from "./effect-error.js";
import type { TrackerEffectError } from "./effect-error.js";

// An AniList entry has exactly one status, so a title sits in at most one of
// these collections. Paperback then sends a status change as one `move`.
const ANILIST_STATUS_GROUP = "anilist-status";

export const MANAGED_COLLECTIONS: ManagedCollection[] = [
  { id: "reading", title: "Reading", exclusiveGroup: ANILIST_STATUS_GROUP },
  { id: "on_hold", title: "On Hold", exclusiveGroup: ANILIST_STATUS_GROUP },
  { id: "plan_to_read", title: "Planned", exclusiveGroup: ANILIST_STATUS_GROUP },
  { id: "dropped", title: "Dropped", exclusiveGroup: ANILIST_STATUS_GROUP },
  { id: "re_reading", title: "Re-reading", exclusiveGroup: ANILIST_STATUS_GROUP },
  { id: "completed", title: "Completed", exclusiveGroup: ANILIST_STATUS_GROUP },
];

// Deletion on AniList is keyed by the numeric list-entry row, not the media
// row. Saves return it; this cache bridges saves and later nukes within a
// session, with a library-wide fetch as the fallback.
const mediaListEntryIds = new Map<string, number>();

// Paperback before types alpha.93 emitted a collection MOVE as
// deletion-from-old + addition-to-new, and nuking on deletion destroyed
// entries mid-move (observed: Reading -> Dropped deleted the AniList entry).
// Removals park here and only execute as real nukes after a quiet window AND
// a live-status recheck; any add or move for the same title cancels the
// pending nuke.
interface PendingNuke {
  readonly entryId: string;
  readonly anilistId: string;
  readonly collectionId: string;
  readonly at: number;
}

interface PendingNukes {
  [anilistId: string]: PendingNuke;
}

const PENDING_NUKES_KEY = "manifold.pending-nukes";
const NUKE_QUIET_MS = 120_000;
const REGISTRY_RESOLVE_BATCH_SIZE = 50;

// Registry reconciliation (setListState / nukeEntry) must reach the personal
// API even when the call fails: the device applies changes directly, but the
// registry is the cross-device source of truth. Failed reconciles persist in
// Application state — surviving restarts — and retry on every later flush.
type PendingReconcile =
  | {
      readonly kind: "setListState";
      readonly entryId: string;
      readonly status: AniListReadingStatus;
      readonly backupIdentity?: MalBackupIdentity;
      readonly at: number;
    }
  | { readonly kind: "nukeEntry"; readonly entryId: string; readonly at: number };

type PendingReconciles = { [entryId: string]: PendingReconcile };

const PENDING_RECONCILES_KEY = "manifold.pending-reconciles";

const isNonEmptyString = (value: unknown): value is string => isString(value) && value.length > 0;

const isMalBackupIdentity = (value: unknown): value is MalBackupIdentity => {
  if (!isJsonObject(value) || !isNonEmptyString(value["anilistId"])) {
    return false;
  }

  if (value["malId"] !== undefined && !isNonEmptyString(value["malId"])) {
    return false;
  }

  return isJsonArray(value["titles"]) && value["titles"].every(isNonEmptyString);
};

const readPendingReconciles = (): PendingReconciles => {
  const raw = Application.getState(PENDING_RECONCILES_KEY);

  if (!isString(raw)) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isJsonObject(parsed)) {
      return {};
    }

    const reconciles: [string, PendingReconcile][] = [];

    for (const [entryId, value] of Object.entries(parsed)) {
      if (!isJsonObject(value) || !isFiniteNumber(value["at"]) || value["at"] < 0) {
        continue;
      }

      if (
        value["kind"] === "setListState" &&
        isString(value["entryId"]) &&
        value["entryId"] === entryId
      ) {
        const status = parseAniListReadingStatus(isString(value["status"]) ? value["status"] : "");

        if (status === undefined) {
          continue;
        }

        const backup = value["backupIdentity"];
        reconciles.push([
          entryId,
          {
            kind: "setListState",
            entryId,
            status,
            ...(isMalBackupIdentity(backup) && { backupIdentity: backup }),
            at: value["at"],
          },
        ]);
      } else if (
        value["kind"] === "nukeEntry" &&
        isString(value["entryId"]) &&
        value["entryId"] === entryId
      ) {
        reconciles.push([entryId, { kind: "nukeEntry", entryId, at: value["at"] }]);
      }
    }

    return Object.fromEntries(reconciles);
  } catch {
    return {};
  }
};

const writePendingReconciles = (pending: PendingReconciles): void => {
  Application.setState(JSON.stringify(pending), PENDING_RECONCILES_KEY);
};

/** Queues a registry reconciliation, superseding any earlier one per entry. */
const enqueueReconcile = (reconcile: PendingReconcile): void => {
  const pending = readPendingReconciles();
  pending[reconcile.entryId] = reconcile;
  writePendingReconciles(pending);
};

/** Drops a reconcile once the registry acknowledged it. */
const acknowledgeReconcile = (reconcile: PendingReconcile): void => {
  const pending = readPendingReconciles();
  const current = pending[reconcile.entryId];

  if (current === undefined || JSON.stringify(current) !== JSON.stringify(reconcile)) {
    return;
  }

  delete pending[reconcile.entryId];
  writePendingReconciles(pending);
};

type ResolvedRegistryRow = {
  readonly id: string;
  readonly providers: readonly {
    readonly provider: string;
    readonly externalId: string;
    readonly title?: string;
  }[];
};

const readPendingNukes = (): PendingNukes => {
  const raw = Application.getState(PENDING_NUKES_KEY);

  if (!isString(raw)) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isJsonObject(parsed)) {
      return {};
    }

    const pending: PendingNukes = {};

    for (const [key, value] of Object.entries(parsed)) {
      if (
        !isJsonObject(value) ||
        !isString(value["entryId"]) ||
        !isString(value["anilistId"]) ||
        key !== value["anilistId"] ||
        !isString(value["collectionId"]) ||
        parseAniListReadingStatus(value["collectionId"]) === undefined ||
        !isFiniteNumber(value["at"]) ||
        !Number.isSafeInteger(value["at"]) ||
        value["at"] < 0
      ) {
        continue;
      }

      pending[key] = {
        entryId: value["entryId"],
        anilistId: value["anilistId"],
        collectionId: value["collectionId"],
        at: value["at"],
      };
    }

    return pending;
  } catch {
    return {};
  }
};

const writePendingNukes = (pending: PendingNukes): void => {
  Application.setState(JSON.stringify(pending), PENDING_NUKES_KEY);
};

// Commits and flushes overlap, and each awaits the network between its steps.
// Every change below therefore reads the stored queue at the moment it writes,
// with nothing awaited in between, so it cannot write back a stale copy and
// drop a nuke (or a cancellation) that another writer stored meanwhile.

/** Queues a nuke, superseding any earlier one for the title. */
const enqueueNuke = (nuke: PendingNuke): void => {
  const pending = readPendingNukes();
  pending[nuke.anilistId] = nuke;
  writePendingNukes(pending);
};

/** Cancels whatever nuke is pending for the title. */
const cancelNuke = (anilistId: string): void => {
  const pending = readPendingNukes();
  delete pending[anilistId];
  writePendingNukes(pending);
};

/** True while the stored nuke for the title is still the one a flush read. */
const isStillPending = (nuke: PendingNuke): boolean => {
  const current = readPendingNukes()[nuke.anilistId];

  return current !== undefined && JSON.stringify(current) === JSON.stringify(nuke);
};

/** Drops a nuke a flush resolved, unless it was cancelled or replaced meanwhile. */
const resolveNuke = (nuke: PendingNuke): void => {
  if (isStillPending(nuke)) {
    cancelNuke(nuke.anilistId);
  }
};

const aniListToken = (): string => {
  const token = Application.getSecureState(ANILIST_SESSION_KEY);

  if (!isString(token) || token.trim().length === 0) {
    throw trackerError("Connect AniList in the manifold: tracker settings first");
  }

  return token.trim();
};

const aniListUserId = (): number => {
  const raw = Application.getState(ANILIST_VIEWER_ID_KEY);

  if (!isString(raw) && !isFiniteNumber(raw)) {
    throw trackerError("AniList session is incomplete, reconnect in settings");
  }

  const userId = Number(raw);

  if (!Number.isSafeInteger(userId) || userId < 1) {
    throw trackerError("AniList session is incomplete, reconnect in settings");
  }

  return userId;
};

export const aniListSessionToken = (): string | undefined => {
  const token = Application.getSecureState(ANILIST_SESSION_KEY);

  return isString(token) && token.trim().length > 0 ? token.trim() : undefined;
};

const rememberListEntryId = (anilistId: string, mediaListEntryId: number | undefined): void => {
  if (mediaListEntryId !== undefined) {
    mediaListEntryIds.set(anilistId, mediaListEntryId);
  }
};

/**
 * Resolves a registry UUID manga id to its AniList external id, preferring
 * the value stamped into SourceManga additionalInfo over an API round trip.
 */
const anilistIdOfEffect = (
  sourceManga: SourceManga,
): Effect.Effect<
  { readonly entryId: string; readonly anilistId: string } | undefined,
  TrackerEffectError
> =>
  Effect.gen(function* () {
    const entryId = sourceManga.mangaId;
    const stamped = sourceManga.mangaInfo.additionalInfo?.["AniList ID"];

    if (stamped) {
      return { entryId, anilistId: stamped };
    }

    const entry = yield* fromPromise(() => configuredPersonalApi().getEntry(entryId));

    const anilistId = entry?.providers.find(
      (provider) => provider.provider === "anilist",
    )?.externalId;

    return anilistId ? { entryId, anilistId } : undefined;
  });

export const getManagedCollections = (): Promise<ManagedCollection[]> => {
  console.log("[manifold] collections:list");

  return Promise.resolve([...MANAGED_COLLECTIONS]);
};

const resolveManagedCollectionEntriesEffect = (
  items: readonly AniListLibraryItem[],
  api: Pick<PersonalApiClient, "resolveEntries">,
): Effect.Effect<ReadonlyMap<string, ResolvedRegistryRow>> =>
  Effect.gen(function* () {
    const byAnilist = new Map<string, ResolvedRegistryRow>();

    for (let index = 0; index < items.length; index += REGISTRY_RESOLVE_BATCH_SIZE) {
      const chunk = items.slice(index, index + REGISTRY_RESOLVE_BATCH_SIZE);

      const outcome = yield* Effect.result(
        fromPromise(() =>
          api.resolveEntries(
            chunk.map((item) => ({
              provider: "anilist" as const,
              providerId: item.anilistId,
              title: item.title,
            })),
          ),
        ),
      );

      if (Result.isFailure(outcome)) {
        const detail =
          outcome.failure instanceof Error ? outcome.failure.message : String(outcome.failure);

        yield* Effect.logError(
          `[manifold] registry resolve batch failed:${index}-${index + chunk.length - 1}:` + detail,
        );
        continue;
      }

      for (const entry of outcome.success) {
        const link = entry.providers.find((provider) => provider.provider === "anilist");

        if (link) {
          byAnilist.set(link.externalId, entry);
        }
      }
    }

    return byAnilist;
  });

export const resolveManagedCollectionEntries = (
  items: readonly AniListLibraryItem[],
  api: Pick<PersonalApiClient, "resolveEntries">,
): Promise<ReadonlyMap<string, ResolvedRegistryRow>> =>
  Effect.runPromise(resolveManagedCollectionEntriesEffect(items, api));

const getManagedCollectionItemsEffect = (
  collections: readonly ManagedCollection[],
): Effect.Effect<ManagedCollectionItems[], TrackerEffectError> =>
  Effect.gen(function* () {
    const statuses = new Set(
      collections.flatMap((collection) => parseAniListReadingStatus(collection.id) ?? []),
    );

    if (statuses.size === 0) {
      return collections.map((collection) => ({ collectionId: collection.id, items: [] }));
    }

    yield* Effect.logInfo(
      `[manifold] collection:fetch:${collections.map((collection) => collection.id).join(",")}:start`,
    );

    // One library fetch and one registry resolution serve every collection.
    const token = aniListToken();
    const library = yield* fromPromise(() => fetchAniListLibrary(token, aniListUserId()));
    const items = library.filter((item) => statuses.has(item.status));

    // Registry first: every collection card carries the provider-neutral UUID
    // as its Paperback manga id so reads/collections bind to registry rows.
    const byAnilist = yield* resolveManagedCollectionEntriesEffect(items, configuredPersonalApi());
    const byStatus = new Map<AniListReadingStatus, SourceManga[]>();

    for (const item of items) {
      const uuid = byAnilist.get(item.anilistId)?.id;

      if (!uuid) {
        // A provider candidate ID cannot be used by registry mutations. Do
        // not expose a card that cannot be read or moved until reconciliation
        // resolves it to a registry UUID.
        continue;
      }

      const shelf = byStatus.get(item.status) ?? [];
      byStatus.set(item.status, shelf);
      shelf.push({
        mangaId: uuid,
        mangaInfo: {
          thumbnailUrl: safeImageUrl(item.coverUrl),
          synopsis: "",
          primaryTitle: item.title,
          secondaryTitles: [],
          contentRating: ContentRating.MATURE,
          additionalInfo: {
            ...(uuid && { "Canonical ID": uuid }),
            "Canonical provider": "registry",
            "AniList ID": item.anilistId,
          },
        },
      });
    }

    return collections.map((collection) => {
      const status = parseAniListReadingStatus(collection.id);

      return {
        collectionId: collection.id,
        items: (status && byStatus.get(status)) ?? [],
      };
    });
  });

export const getManagedCollectionItems = (
  collections: readonly ManagedCollection[],
): Promise<ManagedCollectionItems[]> =>
  Effect.runPromise(getManagedCollectionItemsEffect(collections));

const collectionStatusEffect = (
  collection: ManagedCollection,
): Effect.Effect<AniListReadingStatus, TrackerEffectError> => {
  const status = parseAniListReadingStatus(collection.id);

  return status === undefined
    ? Effect.fail(trackerError(`Unknown manifold collection: ${collection.id}`))
    : Effect.succeed(status);
};

/** Add and move both set the title's AniList status to the target collection. */
const setCollectionStatusEffect = (
  sourceManga: SourceManga,
  collection: ManagedCollection,
): Effect.Effect<void, TrackerEffectError> =>
  Effect.gen(function* () {
    const status = yield* collectionStatusEffect(collection);
    const { token, api } = yield* Effect.try({
      try: () => ({ token: aniListToken(), api: configuredPersonalApi() }),
      catch: (cause) => trackerError(errorMessage(cause)),
    });
    const resolved = yield* anilistIdOfEffect(sourceManga);

    if (!resolved) {
      return yield* trackerError(`No AniList link for ${sourceManga.mangaId}`);
    }

    // Persist the cancellation before the AniList write: if that write fails,
    // a stored nuke from an earlier removal would otherwise fire and delete a
    // title the user put back.
    cancelNuke(resolved.anilistId);
    const result = yield* fromPromise(() => saveAniListStatus(token, resolved.anilistId, status));
    rememberListEntryId(resolved.anilistId, result.mediaListEntryId);
    yield* Effect.logInfo(
      `[manifold] collection:set:${resolved.anilistId}:${status}:entry=${result.mediaListEntryId ?? "?"}`,
    );

    // Device applied it directly; the registry records the new truth without
    // enqueueing a redundant op. The reconcile persists until acknowledged so
    // a failed API call retries across flushes and restarts.
    const reconcile: PendingReconcile = {
      kind: "setListState",
      entryId: resolved.entryId,
      status,
      ...(result.backupIdentity && { backupIdentity: result.backupIdentity }),
      at: yield* Clock.currentTimeMillis,
    };

    enqueueReconcile(reconcile);

    const setOutcome = yield* Effect.result(
      fromPromise(() =>
        api.setListState(resolved.entryId, {
          origin: "device",
          appliedRemotely: true,
          status,
          ...(result.backupIdentity && { backupIdentity: result.backupIdentity }),
        }),
      ),
    );

    if (Result.isSuccess(setOutcome)) {
      acknowledgeReconcile(reconcile);
    } else {
      yield* Effect.logError(
        `[manifold] registry setListState failed, queued for retry:${resolved.entryId}:` +
          (setOutcome.failure instanceof Error
            ? setOutcome.failure.message
            : String(setOutcome.failure)),
      );
    }
  });

/** A removal parks as a pending nuke; the flush executes it after the quiet window. */
const queueRemovalEffect = (
  sourceManga: SourceManga,
  collection: ManagedCollection,
): Effect.Effect<void, TrackerEffectError> =>
  Effect.gen(function* () {
    yield* collectionStatusEffect(collection);
    const resolved = yield* anilistIdOfEffect(sourceManga);

    if (!resolved) {
      return;
    }

    enqueueNuke({
      entryId: resolved.entryId,
      anilistId: resolved.anilistId,
      collectionId: collection.id,
      at: yield* Clock.currentTimeMillis,
    });
  });

const describeChange = (change: ManagedCollectionChange): string => {
  switch (change.type) {
    case "add":
      return `${change.id}:add:${change.sourceManga.mangaId}->${change.to.id}`;
    case "remove":
      return `${change.id}:remove:${change.sourceManga.mangaId}<-${change.from.id}`;
    case "move":
      return `${change.id}:move:${change.sourceManga.mangaId}:${change.from.id}->${change.to.id}`;
  }
};

const applyManagedCollectionChangesEffect = (
  changes: readonly ManagedCollectionChange[],
): Effect.Effect<ManagedCollectionChangeFailure[]> =>
  Effect.gen(function* () {
    yield* Effect.logInfo(`[manifold] collection:apply:[${changes.map(describeChange).join(",")}]`);
    const failures: ManagedCollectionChangeFailure[] = [];

    for (const change of changes) {
      const outcome = yield* Effect.result(
        change.type === "remove"
          ? queueRemovalEffect(change.sourceManga, change.from)
          : setCollectionStatusEffect(change.sourceManga, change.to),
      );

      if (Result.isFailure(outcome)) {
        failures.push({ changeId: change.id, reason: outcome.failure.message });
        yield* Effect.logError(
          `[manifold] collection change failed:${describeChange(change)}:${outcome.failure.message}`,
        );
      }
    }

    // The changes above are already applied or queued, so a failed flush must
    // not report them as failed or reject the call; the next flush retries
    // whatever it left. Exit also catches throws such as a missing login.
    const flushExit = yield* Effect.exit(flushPendingNukesEffect());

    if (Exit.isFailure(flushExit)) {
      yield* Effect.logError(
        `[manifold] pending nuke flush failed:${Cause.pretty(flushExit.cause)}`,
      );
    }

    return failures;
  });

/**
 * Applies every change Paperback sends in one call and returns the ones that
 * failed, so one bad title does not block the rest.
 */
export const applyManagedCollectionChanges = (
  changes: readonly ManagedCollectionChange[],
): Promise<ManagedCollectionChangeFailure[]> =>
  Effect.runPromise(applyManagedCollectionChangesEffect(changes));

/**
 * Executes pending nukes that outlived the quiet window, then retries any
 * queued registry reconciliations. A live-status recheck guards against
 * racing moves: if the entry now sits in a different collection, the
 * deletion was the old half of a move and is cancelled. Called from
 * applyManagedCollectionChanges and the op-drain hook.
 */
const flushPendingNukesEffect = (): Effect.Effect<number, TrackerEffectError> =>
  Effect.gen(function* () {
    const executed = yield* flushDueNukesEffect();
    // Reconcile retries run on every flush, even when no nukes were due.
    yield* flushPendingReconcilesEffect();

    return executed;
  });

export const flushPendingNukes = (): Promise<number> =>
  Effect.runPromise(flushPendingNukesEffect());

const flushDueNukesEffect = (): Effect.Effect<number, TrackerEffectError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;

    const due = Object.entries(readPendingNukes()).filter(
      ([, nuke]) => nowMs - nuke.at >= NUKE_QUIET_MS,
    );

    if (due.length === 0) {
      return 0;
    }

    const token = aniListSessionToken();

    if (!token) {
      return 0;
    }

    const api = configuredPersonalApi();

    const userIdOutcome = yield* Effect.result(
      Effect.try({
        try: () => aniListUserId(),
        catch: (cause) => trackerError(errorMessage(cause)),
      }),
    );

    if (Result.isFailure(userIdOutcome)) {
      return 0;
    }

    const userId = userIdOutcome.success;

    const libraryOutcome = yield* Effect.result(
      fromPromise(() => fetchAniListLibrary(token, userId)),
    );

    if (Result.isFailure(libraryOutcome)) {
      yield* Effect.logError(
        `[manifold] nuke flush library fetch failed:${libraryOutcome.failure instanceof Error ? libraryOutcome.failure.message : String(libraryOutcome.failure)}`,
      );

      return 0;
    }

    const library = new Map(
      libraryOutcome.success.map((item) => [item.anilistId, item.status] as const),
    );

    let executed = 0;

    for (const [anilistId, nuke] of due) {
      // The requests above and each earlier nuke took time: a move may have
      // cancelled this nuke since the queue was read.
      if (!isStillPending(nuke)) {
        continue;
      }

      const live = library.get(anilistId);

      if (live !== undefined && live !== nuke.collectionId) {
        // The entry moved to another collection — not a removal.
        resolveNuke(nuke);
        continue;
      }

      const nukeOutcome = yield* Effect.result(
        Effect.gen(function* () {
          let listEntryId = mediaListEntryIds.get(anilistId);

          if (listEntryId === undefined) {
            const ids = yield* fromPromise(() => fetchAniListMediaListEntryIds(token, userId));
            listEntryId = ids[anilistId];
          }

          // The id lookup took a request: a move may have cancelled this nuke.
          if (!isStillPending(nuke)) {
            return;
          }

          if (listEntryId !== undefined) {
            const deleted = yield* fromPromise(() => deleteAniListEntry(token, listEntryId));
            // Confirmed or not, drop the cached id so a retry refetches a fresh one.
            mediaListEntryIds.delete(anilistId);

            if (!deleted) {
              return yield* trackerError(`AniList did not confirm the delete of ${anilistId}`);
            }

            // A move that arrived during the delete keeps the title: its own
            // AniList write restores the entry, so the registry entry must stay.
            if (!isStillPending(nuke)) {
              return;
            }
          } else {
            yield* Effect.logInfo(`[manifold] nuke skipped, unlisted:${anilistId}`);
          }

          // The AniList side is resolved; drop the pending nuke now. The registry
          // reconciliation persists separately until nukeEntry is acknowledged.
          resolveNuke(nuke);
          executed += 1;

          const reconcile: PendingReconcile = {
            kind: "nukeEntry",
            entryId: nuke.entryId,
            at: nowMs,
          };

          enqueueReconcile(reconcile);

          const registryOutcome = yield* Effect.result(
            fromPromise(() => api.nukeEntry(nuke.entryId)),
          );

          if (Result.isSuccess(registryOutcome)) {
            acknowledgeReconcile(reconcile);
          } else {
            yield* Effect.logError(
              `[manifold] registry nukeEntry failed, queued for retry:${nuke.entryId}:` +
                (registryOutcome.failure instanceof Error
                  ? registryOutcome.failure.message
                  : String(registryOutcome.failure)),
            );
          }

          yield* Effect.logInfo(`[manifold] nuked:${anilistId}:${nuke.entryId}`);
        }),
      );

      if (Result.isFailure(nukeOutcome)) {
        // Keep it pending; the next flush retries.
        yield* Effect.logError(
          `[manifold] nuke failed:${anilistId}:${nukeOutcome.failure instanceof Error ? nukeOutcome.failure.message : String(nukeOutcome.failure)}`,
        );
      }
    }

    return executed;
  });

/**
 * Retries registry reconciliations that earlier commits or nukes queued:
 * failed setListState / nukeEntry calls stay in Application state until the
 * registry acknowledges them, across flushes and restarts.
 */
const flushPendingReconcilesEffect = (
  api: Pick<PersonalApiClient, "setListState" | "nukeEntry"> = configuredPersonalApi(),
): Effect.Effect<number, TrackerEffectError> =>
  Effect.gen(function* () {
    const pending = readPendingReconciles();
    let acknowledged = 0;

    for (const [entryId, reconcile] of Object.entries(pending)) {
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          if (reconcile.kind === "setListState") {
            yield* fromPromise(() =>
              api.setListState(entryId, {
                origin: "device",
                appliedRemotely: true,
                status: reconcile.status,
                ...(reconcile.backupIdentity && { backupIdentity: reconcile.backupIdentity }),
              }),
            );
          } else {
            yield* fromPromise(() => api.nukeEntry(entryId));
          }
        }),
      );

      if (Result.isSuccess(outcome)) {
        acknowledgeReconcile(reconcile);
        acknowledged += 1;
        yield* Effect.logInfo(
          `[manifold] registry reconcile acknowledged:${entryId}:${reconcile.kind}`,
        );
      } else {
        // Keep it queued; the next flush retries.
        yield* Effect.logError(
          `[manifold] registry reconcile retry failed:${entryId}:${reconcile.kind}:` +
            (outcome.failure instanceof Error ? outcome.failure.message : String(outcome.failure)),
        );
      }
    }

    return acknowledged;
  });

export const flushPendingReconciles = (
  api: Pick<PersonalApiClient, "setListState" | "nukeEntry"> = configuredPersonalApi(),
): Promise<number> => Effect.runPromise(flushPendingReconcilesEffect(api));
