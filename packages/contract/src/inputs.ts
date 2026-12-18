import { Schema } from "effect";

import {
  CanonicalProvider,
  ContentProvider,
  ListStatus,
  OpOrigin,
  RegistryProvider,
} from "./literals";

/** AniList identity observed on-device; MAL remains a downstream backup. */
export const MalBackupIdentity = Schema.Struct({
  anilistId: Schema.NonEmptyString,
  malId: Schema.optional(Schema.NonEmptyString),
  titles: Schema.Array(Schema.NonEmptyString),
});

export type MalBackupIdentity = Schema.Schema.Type<typeof MalBackupIdentity>;

export const SetListStateInput = Schema.Struct({
  status: Schema.optional(Schema.NullOr(ListStatus)),
  score: Schema.optional(Schema.NullOr(Schema.Finite)),
  notes: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  completedAt: Schema.optional(Schema.NullOr(Schema.String)),
  // AniList stores volumes read as a whole number from 0 up.
  volumeProgress: Schema.optional(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
  origin: Schema.optional(OpOrigin),
  appliedRemotely: Schema.optional(Schema.Boolean),
  backupIdentity: Schema.optional(MalBackupIdentity),
});

export type SetListStateInput = Schema.Schema.Type<typeof SetListStateInput>;

export const UpsertEntryInput = Schema.Struct({
  id: Schema.NonEmptyString,
  provider: CanonicalProvider,
  providerId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
});

export type UpsertEntryInput = Schema.Schema.Type<typeof UpsertEntryInput>;

export const LinkProviderInput = Schema.Struct({
  provider: RegistryProvider,
  externalId: Schema.NonEmptyString,
  title: Schema.optional(Schema.String),
  sourceName: Schema.optional(Schema.NonEmptyString),
});

export type LinkProviderInput = Schema.Schema.Type<typeof LinkProviderInput>;

/** Entry-targeted link write; reject never replaces an existing identity or owner. */
export const SetProviderLinkInput = Schema.Struct({
  ...LinkProviderInput.fields,
  onConflict: Schema.optional(Schema.Literals(["reject", "replace"])),
  /** Who made the link, for its event; "admin" when left out. */
  origin: Schema.optional(OpOrigin),
});

export type SetProviderLinkInput = Schema.Schema.Type<typeof SetProviderLinkInput>;

export const ResolveEntryInput = Schema.Struct({
  provider: RegistryProvider,
  providerId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
});

export type ResolveEntryInput = Schema.Schema.Type<typeof ResolveEntryInput>;

/**
 * A user-selected provider result. `links` contains only identities proven by
 * provider metadata (for example MangaDex's AniList link), never title guesses.
 */
export const IngestCandidateInput = Schema.Struct({
  provider: RegistryProvider,
  providerId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  links: Schema.optional(Schema.Array(LinkProviderInput)),
});

export type IngestCandidateInput = Schema.Schema.Type<typeof IngestCandidateInput>;

export const RecordReadInput = Schema.Struct({
  eventId: Schema.optional(Schema.NonEmptyString),
  chapterKey: Schema.NonEmptyString,
  chapterNumber: Schema.optional(Schema.Finite),
  volumeNumber: Schema.optional(Schema.Finite),
  provider: ContentProvider,
  sourceMangaId: Schema.NonEmptyString,
  sourceChapterId: Schema.NonEmptyString,
  readAt: Schema.optional(Schema.Finite),
});

export type RecordReadInput = Schema.Schema.Type<typeof RecordReadInput>;

export const CompleteOpsInput = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      opId: Schema.NonEmptyString,
      ok: Schema.Boolean,
      error: Schema.optional(Schema.String),
      mediaListEntryId: Schema.optional(Schema.Finite),
    }),
  ),
});

export type CompleteOpsInput = Schema.Schema.Type<typeof CompleteOpsInput>;

export const SetMangaDexStatusInput = Schema.Struct({
  status: Schema.NullOr(ListStatus),
});

export type SetMangaDexStatusInput = Schema.Schema.Type<typeof SetMangaDexStatusInput>;

export const NukeEntryInput = Schema.Struct({
  origin: Schema.optional(OpOrigin),
});

export type NukeEntryInput = Schema.Schema.Type<typeof NukeEntryInput>;

export const RestoreRegistryBackupInput = Schema.Struct({
  key: Schema.NonEmptyString,
  confirm: Schema.Literal(true),
});

export type RestoreRegistryBackupInput = Schema.Schema.Type<typeof RestoreRegistryBackupInput>;

export const MangaDexMatchInput = Schema.Struct({
  id: Schema.NonEmptyString,
  provider: Schema.Literals(["anilist", "mal"]),
  providerId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  aliases: Schema.Array(Schema.String),
  persistSearchResults: Schema.optional(Schema.Boolean),
  externalIds: Schema.optional(
    Schema.Struct({
      anilist: Schema.optional(Schema.NonEmptyString),
      mal: Schema.optional(Schema.NonEmptyString),
      mangadex: Schema.optional(Schema.NonEmptyString),
    }),
  ),
  metadata: Schema.optional(
    Schema.Struct({
      chapters: Schema.optional(Schema.Finite),
      volumes: Schema.optional(Schema.Finite),
      startDate: Schema.optional(Schema.String),
      endDate: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
    }),
  ),
});

export type MangaDexMatchInput = Schema.Schema.Type<typeof MangaDexMatchInput>;
