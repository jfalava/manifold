/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics schemaSync:off */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isJsonValue } from "@manifold/json";
import type { JsonValue } from "@manifold/json";
import { toJsonText } from "@manifold/json/text";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { Schema } from "effect";
import { ReadingTelemetry, RegistryBackupMetadata } from "@manifold/contract";
import { epochMillisNow } from "../src/effect-host";

// Compaction, the Reading page and backup/restore on the real sync Durable Object.
const fixture = `
import { ManifoldSync } from './src/manifold-sync.ts';
export class TestSync extends ManifoldSync {
  async alarm() {}
  async runSql(statements) {
    for (const [sql, ...params] of statements) this.ctx.storage.sql.exec(sql, ...params);
  }
  async rows(sql) { return this.ctx.storage.sql.exec(sql).toArray(); }
}
export default { async fetch(request, env) {
  const input = await request.json();
  const sync = env.MANIFOLD_SYNC.getByName('default');
  if (input.op === 'sql') { await sync.runSql(input.statements); return Response.json({ ok: true }); }
  if (input.op === 'rows') return Response.json(await sync.rows(input.sql));
  if (input.op === 'compact') return Response.json(await sync.compactReadBursts());
  if (input.op === 'telemetry') return Response.json(await sync.readingTelemetry());
  if (input.op === 'backup') return Response.json(await sync.backupRegistry());
  if (input.op === 'restore') return Response.json(await sync.restoreBackup(input.key));
  return Response.json({ ok: false }, { status: 400 });
} };`;

const Compacted = Schema.Struct({ bursts: Schema.Finite, reads: Schema.Finite });
const Burst = Schema.Struct({
  entry_id: Schema.String,
  started_at: Schema.Finite,
  chapters: Schema.Finite,
});
const ReadRow = Schema.Struct({ event_id: Schema.String });

const DAY = 24 * 60 * 60 * 1000;
const NOW = epochMillisNow();
// Alpha: an old bulk mark of 5, an old real read 61 s after it, a later real read, and a
// recent bulk mark of 4 that must stay raw.
const ALPHA_OLD_BURST = [0, 30_000, 60_000, 90_000, 120_000].map(
  (offset) => NOW - 20 * DAY + offset,
);
const ALPHA_READS = [NOW - 20 * DAY + 181_000, NOW - 19 * DAY];
const ALPHA_RECENT_BURST = [0, 10_000, 20_000, 30_000].map((offset) => NOW - 2 * DAY + offset);
// Beta: a bulk mark of 4 just past two weeks, and three quick reads, which are reading.
const BETA_OLD_BURST = [0, 5000, 10_000, 15_000].map((offset) => NOW - 15 * DAY + offset);
const BETA_QUICK = [0, 20_000, 40_000].map((offset) => NOW - 25 * DAY + offset);

type SqlStatement = [string, ...(string | number | null)[]];

const reads = (entry: string, label: string, times: readonly number[]): SqlStatement[] =>
  times.map((readAt, index) => [
    "INSERT INTO read_events (event_id, entry_id, chapter_key, read_at) VALUES (?, ?, ?, ?)",
    `${entry}:${label}:${index}`,
    entry,
    `kagane:${entry}:${label}:${index}`,
    readAt,
  ]);

describe("bulk-mark compaction", () => {
  let worker: Miniflare;

  beforeAll(async () => {
    const built = await build({
      stdin: { contents: fixture, resolveDir: process.cwd(), loader: "js" },
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      external: ["cloudflare:workers"],
    });

    const [output] = built.outputFiles;

    if (!output) {
      throw new Error("esbuild produced no output");
    }

    worker = new Miniflare(
      convertV4MiniflareOptions({
        name: "read-compaction-test",
        modules: true,
        script: output.text,
        compatibilityDate: "2026-08-28",
        durableObjects: { MANIFOLD_SYNC: { className: "TestSync", useSQLite: true } },
        r2Buckets: { REGISTRY_BACKUPS: "registry-backups" },
        bindings: { MANIFOLD_OAUTH_TOKEN_ENCRYPTION_SECRET: "fixture-secret" },
      }),
    );
    // Start the runtime here, or the first test pays for it out of its own time limit.
    await worker.ready;
  }, 30_000);

  afterAll(async () => {
    await worker?.dispose();
  });

  const call = async (body: JsonValue): Promise<JsonValue> => {
    const response = await worker.dispatchFetch("https://fixture.test", {
      method: "POST",
      body: toJsonText(body),
    });
    expect(response.status).toBe(200);
    const value = await response.json();

    if (!isJsonValue(value)) {
      throw new Error("Invalid JSON response");
    }

    return value;
  };

  const sql = (...statements: SqlStatement[]) => call({ op: "sql", statements });
  const compact = async () => Schema.decodeUnknownSync(Compacted)(await call({ op: "compact" }));
  const telemetry = async () =>
    Schema.decodeUnknownSync(ReadingTelemetry)(await call({ op: "telemetry" }));
  const bursts = async () =>
    Schema.decodeUnknownSync(Schema.Array(Burst))(
      await call({ op: "rows", sql: "SELECT * FROM read_bursts ORDER BY started_at" }),
    );
  const readIds = async () =>
    Schema.decodeUnknownSync(Schema.Array(ReadRow))(
      await call({ op: "rows", sql: "SELECT event_id FROM read_events ORDER BY event_id" }),
    ).map((row) => row.event_id);

  it("collapses only bulk marks older than two weeks, and the Reading page doesn't change", async () => {
    await sql(
      [
        "INSERT INTO canonical_entries (id, provider, provider_id, title, created_at, updated_at) VALUES ('alpha', 'local', 'alpha', 'Alpha', 1, 1), ('beta', 'local', 'beta', 'Beta', 1, 1)",
      ],
      ...reads("alpha", "old-burst", ALPHA_OLD_BURST),
      ...reads("alpha", "read", ALPHA_READS),
      ...reads("alpha", "recent-burst", ALPHA_RECENT_BURST),
      ...reads("beta", "old-burst", BETA_OLD_BURST),
      ...reads("beta", "quick", BETA_QUICK),
    );

    const before = await telemetry();
    expect(before.bulkMarks).toEqual([
      { at: ALPHA_OLD_BURST[0], count: 5 },
      { at: BETA_OLD_BURST[0], count: 4 },
      { at: ALPHA_RECENT_BURST[0], count: 4 },
    ]);

    expect(await compact()).toEqual({ bursts: 2, reads: 9 });
    expect(await bursts()).toEqual([
      { entry_id: "alpha", started_at: ALPHA_OLD_BURST[0], chapters: 5 },
      { entry_id: "beta", started_at: BETA_OLD_BURST[0], chapters: 4 },
    ]);
    expect(await readIds()).toEqual([
      "alpha:read:0",
      "alpha:read:1",
      "alpha:recent-burst:0",
      "alpha:recent-burst:1",
      "alpha:recent-burst:2",
      "alpha:recent-burst:3",
      "beta:quick:0",
      "beta:quick:1",
      "beta:quick:2",
    ]);
    expect(await telemetry()).toEqual(before);

    expect(await compact()).toEqual({ bursts: 0, reads: 0 });
  });

  it("counts a resent bulk mark once", async () => {
    const before = await telemetry();
    await sql(...reads("alpha", "old-burst", ALPHA_OLD_BURST));

    expect(await telemetry()).toEqual(before);
    expect(await compact()).toEqual({ bursts: 1, reads: 5 });
    expect((await bursts())[0]).toEqual({
      entry_id: "alpha",
      started_at: ALPHA_OLD_BURST[0],
      chapters: 5,
    });
    expect(await telemetry()).toEqual(before);
  });

  it("backs up and restores the compacted bursts", async () => {
    const saved = await bursts();
    const backup = Schema.decodeUnknownSync(RegistryBackupMetadata)(await call({ op: "backup" }));
    await sql(["DELETE FROM read_bursts"]);
    expect(await bursts()).toEqual([]);

    await call({ op: "restore", key: backup.key });

    expect(await bursts()).toEqual(saved);
  });
});
