import { epochMillisNow } from "../effect-host";

export const now = (): number => epochMillisNow();

export const SYNC_DRAIN_LIMIT = 500;
export const SYNC_RETRY_DELAY_MS = 5000;
export const SYNC_MAX_ATTEMPTS = 5;

/**
 * When a Worker-drained row may next be tried, as SQL over sync_ops or
 * md_status_queue. A new row is due at once. After a failure the wait is four
 * times the previous one (5 s, 20 s, 80 s, 320 s), counted from updated_at,
 * which the failure itself set. Shelf rows from before the column existed have
 * no updated_at and are due at once.
 */
export const SYNC_DUE_AT_SQL = `CASE WHEN attempts = 0 OR updated_at IS NULL THEN 0 ELSE updated_at + (${SYNC_RETRY_DELAY_MS} << (2 * (attempts - 1))) END`;

/** Stored op errors carry titles, ids and upstream bodies; keep room for them. */
export const MAX_ERROR_LENGTH = 2000;

/** MangaDex status shelves: one idempotent PUT per entry; small cap per alarm. */
export const MD_STATUS_DRAIN_LIMIT = 50;
/** How long the stored library is served before statuses and ratings are read again. */
export const MD_LIBRARY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The gap between two MangaDex requests from this object, about 4 a second. MangaDex allows
 * about 5 a second per IP and bans an IP for a while when 429s are ignored.
 */
export const MD_REQUEST_INTERVAL_MS = 250;

/**
 * MangaDex requests one call keeps in flight. MD_REQUEST_INTERVAL_MS sets the rate; this only
 * stops slow answers from holding it below that. A Worker has six connections in all.
 */
export const MD_REQUEST_CONCURRENCY = 4;
