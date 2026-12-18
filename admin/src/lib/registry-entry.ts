import type { ListEvent, ListState } from "@manifold/contract";
import { isFiniteNumber, isString } from "@manifold/json";
import type { JsonObject } from "@manifold/json";
import { Option, Schema } from "effect";

import { filterValueName, statusNames } from "./registry-filters";
import { SaveListStateInput } from "./registry-inputs";

/**
 * The entry page's list state form: the text of each field as typed, what differs from the
 * stored state, and the patch Save sends, which holds the changed fields only and `null` for one
 * emptied. Also how History words each list event.
 */

export const DRAFT_FIELDS = [
  "status",
  "score",
  "volumes",
  "startedAt",
  "completedAt",
  "notes",
] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];
export type Draft = Readonly<Record<DraftField, string>>;

export const draftFieldNames: Record<DraftField, string> = {
  status: "Status",
  score: "Score",
  volumes: "Volumes",
  startedAt: "Started",
  completedAt: "Completed",
  notes: "Notes",
};

const text = (value: string | number | undefined) => (value === undefined ? "" : String(value));

export const draftOf = (state: ListState | undefined): Draft => ({
  status: text(state?.status),
  score: text(state?.score),
  volumes: text(state?.volumeProgress),
  startedAt: text(state?.startedAt),
  completedAt: text(state?.completedAt),
  notes: text(state?.notes),
});

export type Change = Readonly<{ field: DraftField; from: string; to: string }>;

export const changesOf = (state: ListState | undefined, draft: Draft): ReadonlyArray<Change> => {
  const stored = draftOf(state);
  return DRAFT_FIELDS.flatMap((field) =>
    draft[field].trim() === stored[field].trim()
      ? []
      : [{ field, from: stored[field], to: draft[field].trim() }],
  );
};

const statusTexts: ReadonlyMap<string, string> = new Map(Object.entries(statusNames));

const statusText = (value: string) => statusTexts.get(value) ?? value;

/** `score 8 → 9`, `volumes cleared`, `notes edited`. */
export const describeChange = ({ field, from, to }: Change): string => {
  const name = draftFieldNames[field].toLowerCase();
  if (to === "") {
    return `${name} cleared`;
  }
  if (field === "notes") {
    return "notes edited";
  }
  if (field === "status") {
    return `status ${statusText(from || "unset")} → ${statusText(to)}`;
  }
  return `${name} ${from === "" ? "—" : from} → ${to}`;
};

/** Why a field's text cannot be saved, or undefined when it can. */
export const fieldError = (field: DraftField, value: string): string | undefined => {
  const trimmed = value.trim();
  if (trimmed === "") {
    return undefined;
  }
  if (field === "volumes") {
    return /^\d+$/u.test(trimmed) ? undefined : "A whole number, 0 or more";
  }
  if (field === "score") {
    const score = Number(trimmed);
    return Number.isFinite(score) && score >= 0 ? undefined : "A number, 0 or more";
  }
  if (field === "startedAt" || field === "completedAt") {
    return /^\d{4}-\d{2}-\d{2}$/u.test(trimmed) ? undefined : "A date, as YYYY-MM-DD";
  }
  return undefined;
};

const patchFields: Record<DraftField, string> = {
  status: "status",
  score: "score",
  volumes: "volumeProgress",
  startedAt: "startedAt",
  completedAt: "completedAt",
  notes: "notes",
};

/**
 * What Save sends: the changed fields only, `null` for one emptied. Undefined while a field is
 * refused.
 */
export const patchOf = (
  entryId: string,
  state: ListState | undefined,
  draft: Draft,
): typeof SaveListStateInput.Type | undefined => {
  const changes = changesOf(state, draft);
  if (changes.some(({ field, to }) => fieldError(field, to) !== undefined)) {
    return undefined;
  }
  const isNumber = (field: DraftField) => field === "score" || field === "volumes";
  const patch = Object.fromEntries(
    changes.map(({ field, to }) => {
      if (to === "") {
        return [patchFields[field], null];
      }
      return [patchFields[field], isNumber(field) ? Number(to) : to];
    }),
  );
  return Option.getOrUndefined(Schema.decodeOption(SaveListStateInput)({ entryId, ...patch }));
};

// HISTORY

export const eventKindNames = new Map([
  ["list.state", "List state"],
  ["link.set", "Linked"],
  ["link.remove", "Unlinked"],
  ["link.observed", "Link seen"],
  ["list.nuke", "Nuked"],
  ["list.resurrect", "Brought back"],
  ["candidate.ingest", "Created"],
  ["mal.backup.bound", "MAL backup"],
]);

const stateWords: ReadonlyArray<readonly [string, string]> = [
  ["status", "status"],
  ["score", "score"],
  ["volumeProgress", "volumes"],
  ["startedAt", "started"],
  ["completedAt", "completed"],
  ["notes", "notes"],
];

/** List-state fields in words, as a list.state event or an AniList op carries them. */
export const describeListChanges = (detail: JsonObject): string =>
  stateWords
    .flatMap(([key, name]) => {
      if (!(key in detail)) {
        return [];
      }
      const value = detailText(detail, key);
      if (value === undefined || value === "") {
        return [`${name} cleared`];
      }
      if (key === "notes") {
        return ["notes edited"];
      }
      return [`${name} ${key === "status" ? statusText(value) : value}`];
    })
    .join(", ");

/** A string or number field of `detail`, as text. */
export const detailText = (detail: JsonObject, key: string): string | undefined => {
  const value = detail[key];
  return isString(value) || isFiniteNumber(value) ? String(value) : undefined;
};

/** What an event changed, in words; empty when its detail says nothing more than its kind. */
export const describeEvent = (event: ListEvent): string => {
  const detail = event.detail ?? {};
  const string = (key: string) => detailText(detail, key);
  const provider = filterValueName(string("provider") ?? "");
  switch (event.kind) {
    case "list.state":
      return describeListChanges(detail);
    case "link.set":
    case "link.observed":
      return `${provider} ${string("externalId") ?? ""}`.trim();
    case "link.remove":
      return provider;
    case "list.nuke": {
      const anilistId = string("anilistId");
      return anilistId === undefined ? "" : `AniList ${anilistId} deleted`;
    }
    case "candidate.ingest":
      return `from ${provider} ${string("providerId") ?? ""}`.trim();
    case "mal.backup.bound":
      return `bound to ${string("externalId") ?? "?"}`;
    default:
      return "";
  }
};
