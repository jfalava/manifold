import type { SqlHost } from "./host";
import { now } from "./constants";

export function migrate(host: SqlHost): void {
  host.ctx.storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS canonical_entries (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // Big-bang registry: entries are provider-neutral rows keyed by a minted
  // UUID; the provider columns record the minting source only.
  try {
    host.ctx.storage.sql.exec("ALTER TABLE canonical_entries ADD COLUMN tombstoned_at INTEGER");
  } catch {
    // Column already exists.
  }

  try {
    host.ctx.storage.sql.exec("ALTER TABLE canonical_entries DROP COLUMN chapter_source");
  } catch {
    // Column is absent on source-free registries.
  }

  try {
    host.ctx.storage.sql.exec("ALTER TABLE oauth_sessions ADD COLUMN return_path TEXT");
  } catch {
    // Column already exists.
  }

  host.ctx.storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS provider_links (
      entry_id TEXT NOT NULL REFERENCES canonical_entries(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      title TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (entry_id, provider)
    );

    CREATE INDEX IF NOT EXISTS provider_links_external
      ON provider_links (provider, external_id);

    CREATE TABLE IF NOT EXISTS read_events (
      event_id TEXT PRIMARY KEY,
      entry_id TEXT NOT NULL REFERENCES canonical_entries(id) ON DELETE CASCADE,
      chapter_key TEXT NOT NULL,
      read_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS progress_state (
      entry_id TEXT PRIMARY KEY REFERENCES canonical_entries(id) ON DELETE CASCADE,
      chapter_key TEXT NOT NULL,
      chapter_number REAL,
      volume_number REAL,
      provider TEXT,
      source_chapter_id TEXT,
      read_at INTEGER NOT NULL,
      version INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS md_status_queue (
      entry_id TEXT PRIMARY KEY REFERENCES canonical_entries(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS md_feed_stats (
      manga_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      computed_at INTEGER NOT NULL
    );

    -- The MangaDex library as last read, in MangaDex's order. A copy of upstream, so backups
    -- leave it out; rated is 1 or 0, and NULL when ratings could not be read.
    CREATE TABLE IF NOT EXISTS md_library (
      manga_id TEXT PRIMARY KEY,
      position INTEGER NOT NULL,
      status TEXT NOT NULL,
      title TEXT,
      cover_url TEXT,
      rated INTEGER,
      rating REAL,
      rating_created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS oauth_sessions (
      provider TEXT NOT NULL,
      state TEXT NOT NULL,
      code_verifier TEXT,
      redirect_uri TEXT NOT NULL,
      return_path TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (provider, state)
    );

    CREATE TABLE IF NOT EXISTS oauth_tokens (
      provider TEXT PRIMARY KEY,
      access_token TEXT NOT NULL,
      refresh_token TEXT,
      token_type TEXT NOT NULL,
      expires_at INTEGER,
      scope TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manifold_oauth_requests (
      provider_state TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      outer_state TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      provider_code_verifier TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manifold_oauth_codes (
      code_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      subject TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manifold_device_grants (
      device_code_hash TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      client_id TEXT NOT NULL,
      status TEXT NOT NULL,
      subject TEXT,
      provider_state TEXT UNIQUE,
      provider_code_verifier TEXT,
      browser_binding_hash TEXT,
      interval_seconds INTEGER NOT NULL,
      last_polled_at INTEGER,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manifold_sessions (
      access_token_hash TEXT PRIMARY KEY,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      subject TEXT NOT NULL,
      access_expires_at INTEGER NOT NULL,
      refresh_expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      revoked_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS list_state (
      entry_id TEXT PRIMARY KEY REFERENCES canonical_entries(id) ON DELETE CASCADE,
      status TEXT,
      score REAL,
      notes TEXT,
      started_at TEXT,
      completed_at TEXT,
      volume_progress REAL,
      media_list_entry_id INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_ops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      op_id TEXT NOT NULL UNIQUE,
      target TEXT NOT NULL,
      kind TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'device',
      payload TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS sync_ops_drain
      ON sync_ops (target, state, id);

    CREATE TABLE IF NOT EXISTS list_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id TEXT NOT NULL REFERENCES canonical_entries(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      origin TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS list_events_entry
      ON list_events (entry_id, id);

    DROP TABLE IF EXISTS update_probe_failures;

    CREATE INDEX IF NOT EXISTS read_events_entry_time
      ON read_events (entry_id, read_at);

    -- Bulk marks older than two weeks, one row per burst (see compactReadBursts).
    CREATE TABLE IF NOT EXISTS read_bursts (
      entry_id TEXT NOT NULL REFERENCES canonical_entries(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL,
      chapters INTEGER NOT NULL,
      PRIMARY KEY (entry_id, started_at)
    );
  `);

  try {
    host.ctx.storage.sql.exec("ALTER TABLE md_status_queue ADD COLUMN last_error TEXT");
  } catch {
    // Column already exists.
  }

  try {
    // Time of the last failed attempt; the retry backoff counts from it.
    host.ctx.storage.sql.exec("ALTER TABLE md_status_queue ADD COLUMN updated_at INTEGER");
  } catch {
    // Column already exists.
  }

  try {
    host.ctx.storage.sql.exec("ALTER TABLE provider_links ADD COLUMN source_name TEXT");
  } catch {
    // Column already exists.
  }

  migrateLegacyOutbox(host);
  retireComix(host);
  dropLegacyMangaDexSyncOps(host);
}

/**
 * Also run inside restore's transaction. mangadex.sync predates the op kinds
 * the contract knows: the drain cannot decode it as a read and GET /v1/ops
 * fails to encode it, so a retry that revives one only blocks it again.
 */
export function dropLegacyMangaDexSyncOps(host: SqlHost): void {
  host.ctx.storage.sql.exec("DELETE FROM sync_ops WHERE kind = 'mangadex.sync'");
}

/** Also run inside restore's transaction: old snapshots must not revive a retired source. */
export function retireComix(host: SqlHost): void {
  // Keep UUIDs, list state, numeric progress, event IDs, and pending external
  // work. Historical keys are opaque; hex preserves identity without exposing
  // a retired source namespace or confusing it with a live MangaDex chapter.
  host.ctx.storage.sql.exec(`
    UPDATE canonical_entries SET provider = 'local', provider_id = id
      WHERE provider = 'comix';
    UPDATE progress_state
      SET chapter_key = 'historical:' || hex(chapter_key),
          provider = NULL, source_chapter_id = NULL
      WHERE provider = 'comix' OR substr(chapter_key, 1, 6) = 'comix:';
    UPDATE read_events
      SET chapter_key = 'historical:' || hex(chapter_key)
      WHERE substr(chapter_key, 1, 6) = 'comix:';
    DELETE FROM provider_links WHERE provider = 'comix';
  `);
}

export function migrateLegacyOutbox(host: SqlHost): void {
  const legacy = host.ctx.storage.sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_outbox'",
    )
    .toArray()[0];

  if (!legacy) {
    return;
  }

  const timestamp = now();
  host.ctx.storage.sql.exec(
    `INSERT OR IGNORE INTO sync_ops
       (op_id, target, kind, origin, payload, state, attempts, last_error, created_at, updated_at)
     SELECT event_id, 'mangadex', 'mangadex.read', 'device',
            payload, status, attempts, NULL, created_at, ?
     FROM sync_outbox`,
    timestamp,
  );
  host.ctx.storage.sql.exec("DROP TABLE sync_outbox");
}
