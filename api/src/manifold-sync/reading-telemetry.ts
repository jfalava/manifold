import type { SyncHost } from "./host";
import type { ReadingTelemetry } from "../domain";

/** Reads of one title at most this far apart belong to one burst. */
const BURST_GAP_MS = 60_000;

/** A burst this long is a bulk mark: chapters marked read in one go, not read one by one. */
const BULK_MARK_MIN = 4;

const TOP_TITLES = 10;

/**
 * Every read_event, split into reads and bulk marks. Paperback marks whole titles read at once,
 * and those marks are most of the table (96% in December 2026), so a chart of reading times must
 * leave them out. A burst starts at a title's first read after a gap longer than a minute.
 */
export function readingTelemetry(host: SyncHost): ReadingTelemetry {
  const rows = host.ctx.storage.sql
    .exec<{ entry_id: string; read_at: number; size: number; burst_at: number }>(
      `WITH gaps AS (
         SELECT entry_id, event_id, read_at,
           CASE WHEN read_at - LAG(read_at) OVER titles <= ? THEN 0 ELSE 1 END AS starts
         FROM read_events
         WINDOW titles AS (PARTITION BY entry_id ORDER BY read_at, event_id)
       ),
       bursts AS (
         SELECT entry_id, read_at,
           SUM(starts) OVER (
             PARTITION BY entry_id ORDER BY read_at, event_id ROWS UNBOUNDED PRECEDING
           ) AS burst
         FROM gaps
       )
       SELECT entry_id, read_at,
         COUNT(*) OVER (PARTITION BY entry_id, burst) AS size,
         MIN(read_at) OVER (PARTITION BY entry_id, burst) AS burst_at
       FROM bursts
       ORDER BY read_at`,
      BURST_GAP_MS,
    )
    .toArray();

  const reads: number[] = [];
  const bulkMarks = new Map<string, { at: number; count: number }>();
  const readsByEntry = new Map<string, number>();

  for (const row of rows) {
    if (row.size >= BULK_MARK_MIN) {
      bulkMarks.set(`${row.entry_id} ${row.burst_at}`, { at: row.burst_at, count: row.size });
    } else {
      reads.push(row.read_at);
      readsByEntry.set(row.entry_id, (readsByEntry.get(row.entry_id) ?? 0) + 1);
    }
  }

  const top = [...readsByEntry].sort(([, a], [, b]) => b - a).slice(0, TOP_TITLES);
  const titles = new Map(
    top.length === 0
      ? []
      : host.ctx.storage.sql
          .exec<{ id: string; title: string }>(
            `SELECT id, title FROM canonical_entries WHERE id IN (${top.map(() => "?").join(", ")})`,
            ...top.map(([entryId]) => entryId),
          )
          .toArray()
          .map((row) => [row.id, row.title]),
  );

  return {
    reads,
    bulkMarks: [...bulkMarks.values()],
    topTitles: top.map(([entryId, count]) => ({
      entryId,
      title: titles.get(entryId) ?? entryId,
      count,
    })),
  };
}
