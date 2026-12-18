import type { OpKind, SyncOp } from "@manifold/contract";
import { isJsonObject, isString } from "@manifold/json";
import type { JsonObject } from "@manifold/json";

import { describeListChanges, detailText } from "./registry-entry";

/**
 * The Sync operations page's words for an op: the state it failed into, and what it was trying
 * to do, read from its payload.
 */

/** A pending op with an error is between attempts; it reads as retrying. */
export const ERROR_STATES = ["retrying", "failed", "blocked"] as const;
export type ErrorState = (typeof ERROR_STATES)[number];

export const errorStateOf = (op: SyncOp): ErrorState =>
  op.state === "failed" || op.state === "blocked" ? op.state : "retrying";

/** An error state's pill: its `data-tone` and its name. */
export const stateTones: Record<ErrorState, string> = {
  retrying: "orange",
  failed: "red",
  blocked: "red",
};

export const stateNames: Record<ErrorState, string> = {
  retrying: "Retrying",
  failed: "Failed",
  blocked: "Blocked",
};

export const OP_TARGETS = ["anilist", "mal", "mangadex"] as const;

export const targetNames: Record<(typeof OP_TARGETS)[number], string> = {
  anilist: "AniList",
  mal: "MAL",
  mangadex: "MangaDex",
};

export const entryIdOf = (op: SyncOp): string | undefined => {
  const id = op.payload.entryId;
  return isString(id) && id !== "" ? id : undefined;
};

const anilistOf = (payload: JsonObject) => `AniList ${detailText(payload, "anilistId") ?? "?"}`;

const describeAniListChanges = (payload: JsonObject) => {
  const changes = describeListChanges(payload);
  return changes === "" ? `Update ${anilistOf(payload)}` : `${anilistOf(payload)}: ${changes}`;
};

const describers: Record<OpKind, (payload: JsonObject) => string> = {
  "anilist.status": describeAniListChanges,
  "anilist.fields": describeAniListChanges,
  "anilist.progress": describeAniListChanges,
  "anilist.delete": (payload) => `Delete ${anilistOf(payload)} from the list`,
  "mal.status": (payload) => {
    const identity = payload.backupIdentity;
    const malId = isJsonObject(identity) ? detailText(identity, "malId") : undefined;
    return malId === undefined
      ? "Back up the status to MAL, matched by title"
      : `Back up the status to MAL ${malId}`;
  },
  "mangadex.read": (payload) => {
    const chapter = detailText(payload, "chapterNumber");
    return chapter === undefined
      ? "Mark a chapter read on MangaDex"
      : `Mark chapter ${chapter} read on MangaDex`;
  },
};

/** What the op was sent to do: `AniList 30002: status On hold, score 9`. */
export const describeOp = (op: SyncOp): string => describers[op.kind](op.payload);
