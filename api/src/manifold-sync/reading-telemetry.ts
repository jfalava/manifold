import type { SyncHost } from "./host";
import type { ReadingTelemetry } from "../domain";

/** Reads of one title at most this far apart belong to one burst. */
const BURST_GAP_MS = 60_000;

/** A burst this long is a bulk mark: chapters marked read in one go, not read one by one. */
const BULK_MARK_MIN = 4;

const TOP_TITLES = 10;

/** Bursts whose first read is older than this are compacted into read_bursts. */
export const READ_BURST_COMPACT_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Each read_event with the size and start of its burst. A burst starts at a title's first read
 * after a gap longer than BURST_GAP_MS; bursts are maximal, so removing whole bursts never
 * regroups the reads that remain.
 */
const BURSTS_SQL = `WITH gaps AS (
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
     MIN(read_at) OVER (PARTITION BY entry_id, burst) AS burst_at,
     MAX(read_at) OVER (PARTITION BY entry_id, burst) AS burst_end
   FROM bursts`;

interface BurstRow extends Record<string, SqlStorageValue> {
  entry_id: string;
  read_at: number;
  size: number;
  burst_at: number;
  burst_end: number;
}

/**
 * Replaces every bulk mark that started before `cutoff` with one read_bursts row holding its
 * title, start and chapter count, in one transaction. Real reads stay in read_events forever;
 * recent bursts stay raw so a device that resends an event is still recognised as a duplicate.
 */
export function compactReadBursts(
  host: SyncHost,
  cutoff: number,
): { readonly bursts: number; readonly reads: number } {
  return host.ctx.storage.transactionSync(() => {
    const sql = host.ctx.storage.sql;
    const old = new Map<string, { entryId: string; start: number; end: number; size: number }>();

    for (const row of sql.exec<BurstRow>(BURSTS_SQL, BURST_GAP_MS).toArray()) {
      if (row.size >= BULK_MARK_MIN && row.burst_at < cutoff) {
        old.set(`${row.entry_id} ${row.burst_at}`, {
          entryId: row.entry_id,
          start: row.burst_at,
          end: row.burst_end,
          size: row.size,
        });
      }
    }

    let reads = 0;

    for (const burst of old.values()) {
      // A resent burst lands on the same start; keep the larger count rather than adding.
      sql.exec(
        `INSERT INTO read_bursts (entry_id, started_at, chapters) VALUES (?, ?, ?)
         ON CONFLICT (entry_id, started_at) DO UPDATE SET chapters = MAX(chapters, excluded.chapters)`,
        burst.entryId,
        burst.start,
        burst.size,
      );
      // Every read of this title inside the burst's span belongs to the burst.
      sql.exec(
        "DELETE FROM read_events WHERE entry_id = ? AND read_at BETWEEN ? AND ?",
        burst.entryId,
        burst.start,
        burst.end,
      );
      reads += burst.size;
    }

    return { bursts: old.size, reads };
  });
}

/**
 * Every read, split into reads and bulk marks. Paperback marks whole titles read at once, and
 * those marks were 96% of read_events in December 2026, so a chart of reading times must leave
 * them out. Old bulk marks live compacted in read_bursts; recent ones are still raw rows.
 */
export function readingTelemetry(host: SyncHost): ReadingTelemetry {
  const rows = host.ctx.storage.sql
    .exec<BurstRow>(`${BURSTS_SQL} ORDER BY read_at`, BURST_GAP_MS)
    .toArray();
  const compacted = host.ctx.storage.sql
    .exec<{ entry_id: string; started_at: number; chapters: number }>(
      "SELECT entry_id, started_at, chapters FROM read_bursts ORDER BY started_at",
    )
    .toArray();

  const reads: number[] = [];
  const bulkMarks = new Map<string, { at: number; count: number }>(
    compacted.map((burst) => [
      `${burst.entry_id} ${burst.started_at}`,
      { at: burst.started_at, count: burst.chapters },
    ]),
  );
  const readsByEntry = new Map<string, number>();

  for (const row of rows) {
    if (row.size >= BULK_MARK_MIN) {
      const key = `${row.entry_id} ${row.burst_at}`;
      // A resent burst can still be raw beside its compacted row; count it once, as compaction will.
      const count = Math.max(bulkMarks.get(key)?.count ?? 0, row.size);
      bulkMarks.set(key, { at: row.burst_at, count });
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
    bulkMarks: [...bulkMarks.values()].sort((left, right) => left.at - right.at),
    topTitles: top.map(([entryId, count]) => ({
      entryId,
      title: titles.get(entryId) ?? entryId,
      count,
    })),
  };
}
