import { DateTime } from "effect";
import { toPrettyJsonText } from "@manifold/json/text";
import type { RegistryHistoryFile } from "../registry-history";
import type { SyncHost } from "./host";

interface HistoryEntryRow extends Record<string, SqlStorageValue> {
  id: string;
  provider: string;
  provider_id: string;
  title: string;
  tombstoned_at: number | null;
}

interface HistoryLinkRow extends Record<string, SqlStorageValue> {
  entry_id: string;
  provider: string;
  external_id: string;
  source_name: string | null;
}

interface HistoryListRow extends Record<string, SqlStorageValue> {
  entry_id: string;
  status: string | null;
  score: number | null;
  notes: string | null;
  started_at: string | null;
  completed_at: string | null;
  volume_progress: number | null;
}

interface HistoryProgressRow extends Record<string, SqlStorageValue> {
  entry_id: string;
  chapter_key: string;
  chapter_number: number | null;
  volume_number: number | null;
  provider: string | null;
  read_at: number;
}

export interface RegistryHistoryRows {
  readonly entries: readonly HistoryEntryRow[];
  readonly links: readonly HistoryLinkRow[];
  readonly lists: readonly HistoryListRow[];
  readonly progress: readonly HistoryProgressRow[];
}

const isoTime = (millis: number): string => DateTime.formatIso(DateTime.makeUnsafe(millis));

const byEntry = <Row extends { readonly entry_id: string }>(
  rows: readonly Row[],
): Map<string, Row[]> => {
  const grouped = new Map<string, Row[]>();

  for (const row of rows) {
    const group = grouped.get(row.entry_id);

    if (group) {
      group.push(row);
    } else {
      grouped.set(row.entry_id, [row]);
    }
  }

  return grouped;
};

/**
 * One JSON file per entry, holding what a person would want to diff: the
 * title, links, list state and reading progress. Timestamps that move without
 * a real change (`updated_at`, which every device ingest rewrites) and secrets
 * stay out, so a file changes only when the entry does. Keys are written in
 * sorted order.
 */
export const renderRegistryHistory = (
  rows: RegistryHistoryRows,
): readonly RegistryHistoryFile[] => {
  const links = byEntry(rows.links);
  const lists = byEntry(rows.lists);
  const progress = byEntry(rows.progress);

  return [...rows.entries]
    .sort((left, right) => (left.id < right.id ? -1 : 1))
    .map((entry) => {
      const list = lists.get(entry.id)?.[0];
      const read = progress.get(entry.id)?.[0];
      const document = {
        canonical: { id: entry.provider_id, provider: entry.provider },
        id: entry.id,
        links: (links.get(entry.id) ?? [])
          .map((link) => ({
            externalId: link.external_id,
            provider: link.provider,
            sourceName: link.source_name,
          }))
          .sort((left, right) => (left.provider < right.provider ? -1 : 1)),
        list:
          list === undefined
            ? null
            : {
                completedAt: list.completed_at,
                notes: list.notes,
                score: list.score,
                startedAt: list.started_at,
                status: list.status,
                volumes: list.volume_progress,
              },
        progress:
          read === undefined
            ? null
            : {
                chapter: read.chapter_number,
                chapterKey: read.chapter_key,
                readAt: isoTime(read.read_at),
                source: read.provider,
                volume: read.volume_number,
              },
        title: entry.title,
        tombstonedAt: entry.tombstoned_at === null ? null : isoTime(entry.tombstoned_at),
      };

      return { id: entry.id, text: `${toPrettyJsonText(document)}\n` };
    });
};

/** Reads the registry in one synchronous turn, so the files describe one moment. */
export const registryHistoryFiles = (host: SyncHost): readonly RegistryHistoryFile[] => {
  const sql = host.ctx.storage.sql;

  return renderRegistryHistory({
    entries: sql
      .exec<HistoryEntryRow>(
        "SELECT id, provider, provider_id, title, tombstoned_at FROM canonical_entries",
      )
      .toArray(),
    links: sql
      .exec<HistoryLinkRow>(
        "SELECT entry_id, provider, external_id, source_name FROM provider_links",
      )
      .toArray(),
    lists: sql
      .exec<HistoryListRow>(
        "SELECT entry_id, status, score, notes, started_at, completed_at, volume_progress FROM list_state",
      )
      .toArray(),
    progress: sql
      .exec<HistoryProgressRow>(
        "SELECT entry_id, chapter_key, chapter_number, volume_number, provider, read_at FROM progress_state",
      )
      .toArray(),
  });
};
