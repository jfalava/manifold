/**
 * Payload schemas for the admin API's writes (../api.ts), which run the programs
 * in `./registry`. The browser is the caller, so its input is a claim: HttpApi
 * decodes it with these before any of it reaches an API path, query or body.
 */

import { AuthProvider, ListStatus, RegistryProvider, SetListStateInput } from "@manifold/contract";
import { Schema } from "effect";

/** MangaDex manga ids are UUIDs; anything else must not reach an API path. */
const MangaDexId = Schema.String.check(Schema.isUUID());

export const SaveListStateInput = Schema.Struct({
  entryId: Schema.NonEmptyString,
  status: SetListStateInput.fields.status,
  score: SetListStateInput.fields.score,
  notes: SetListStateInput.fields.notes,
  startedAt: SetListStateInput.fields.startedAt,
  completedAt: SetListStateInput.fields.completedAt,
  volumeProgress: SetListStateInput.fields.volumeProgress,
});

export const BindProviderInput = Schema.Struct({
  entryId: Schema.NonEmptyString,
  provider: RegistryProvider,
  externalId: Schema.NonEmptyString,
});

/** The entry page: an entry's row and its history. */
export const LoadRegistryEntryInput = Schema.Struct({ id: Schema.NonEmptyString });

/** MAL's titles for Find; AniList refuses the Worker, so its ids come from MAL's links. */
export const SearchMalInput = Schema.Struct({ q: Schema.NonEmptyString });

/** MangaDex titles that may be the entry, matched from its AniList or MAL identity. */
export const MatchMangaDexInput = Schema.Struct({ entryId: Schema.NonEmptyString });

export const UnlinkProviderInput = Schema.Struct({
  entryId: Schema.NonEmptyString,
  provider: RegistryProvider,
});

export const NukeEntryInput = Schema.Struct({ entryId: Schema.NonEmptyString });

export const RetryOpInput = Schema.Struct({ opId: Schema.NonEmptyString });

/** `refresh` reads MangaDex again instead of the library the API stored in the last day. */
export const LoadMangaDexLibraryInput = Schema.Struct({
  status: Schema.optional(ListStatus),
  refresh: Schema.optional(Schema.Boolean),
});

export const RefreshMangaDexTitleInput = Schema.Struct({ mangaDexId: MangaDexId });

export const LoadMangaDexStatsInput = Schema.Struct({ ids: Schema.Array(Schema.String) });

export const SetMangaDexStatusInput = Schema.Struct({
  mangaDexId: MangaDexId,
  status: Schema.Union([ListStatus, Schema.Literal("unset")]),
});

export const ImportAniListTokenInput = Schema.Struct({
  accessToken: Schema.String,
  expiresIn: Schema.optional(Schema.Finite),
});

export const DisconnectAuthInput = Schema.Struct({ provider: AuthProvider });
