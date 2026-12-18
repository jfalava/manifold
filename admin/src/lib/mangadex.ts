/** MangaDex reading statuses as the library page shows and sets them, and its cover URLs. */

import type { ListStatus } from "@manifold/contract";

export type MangaDexReadingStatus = ListStatus;

const MANGADEX_READING_STATUSES: readonly MangaDexReadingStatus[] = [
  "reading",
  "completed",
  "dropped",
  "on_hold",
  "plan_to_read",
  "re_reading",
];

/** Every status a title can be set to; `unset` clears it. */
export const MANGADEX_STATUSES: readonly (MangaDexReadingStatus | "unset")[] = [
  ...MANGADEX_READING_STATUSES,
  "unset",
];

export function formatMangaDexStatus(status: string): string {
  if (!status || status === "unset") {
    return "Unset";
  }

  return status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

const READING_STATUS_SET: ReadonlySet<string> = new Set<string>(MANGADEX_READING_STATUSES);

export const isMangaDexReadingStatus = (value: string): value is MangaDexReadingStatus =>
  READING_STATUS_SET.has(value);

/**
 * MangaDex serves a placeholder for hotlinked images — covers must load
 * through the router's /mangadex-cover proxy instead of uploads.mangadex.org.
 */
export const proxiedCoverUrl = (coverUrl: string | undefined): string | undefined => {
  if (!coverUrl) {
    return undefined;
  }

  const match = /\/covers\/([^/]+)\/([^/]+)$/.exec(coverUrl);

  if (!match) {
    return undefined;
  }

  return `/mangadex-cover/${match[1]}/${match[2]}`;
};
