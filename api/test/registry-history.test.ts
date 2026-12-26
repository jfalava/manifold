/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics schemaSync:off */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toJsonText } from "@manifold/json/text";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { Schema } from "effect";
import { RegistryHistoryResponse } from "@manifold/contract";

// The real export against Miniflare's local Artifacts simulator: the sync
// Durable Object renders the files, isomorphic-git clones, commits and pushes,
// and the assertions read the repo back through the binding.
const fixture = `
import { ManifoldSync } from './src/manifold-sync.ts';
import { exportRegistryHistory } from './src/registry-history.ts';
export class TestSync extends ManifoldSync {
  async alarm() {}
  async runSql(statements) {
    for (const [sql, ...params] of statements) this.ctx.storage.sql.exec(sql, ...params);
  }
}
export default { async fetch(request, env) {
  const input = await request.json();
  if (input.op === 'sql') {
    await env.MANIFOLD_SYNC.getByName('default').runSql(input.statements);
    return Response.json({ ok: true });
  }
  if (input.op === 'export') {
    return Response.json({ history: await exportRegistryHistory(env, input.now) });
  }
  if (input.op === 'read') {
    using repo = await env.REGISTRY_HISTORY.get('registry');
    const log = await repo.log({ ref: 'main' });
    const files = {};
    for (const path of input.paths) {
      const blob = await repo.readFile({ ref: 'main', path });
      files[path] = blob === null ? null : await blob.text();
    }
    return Response.json({ log: log.map((c) => ({ hash: c.hash, parents: c.parents, message: c.message })), files });
  }
  return Response.json({ ok: false }, { status: 400 });
} };`;

const ReadResponse = Schema.Struct({
  log: Schema.Array(
    Schema.Struct({
      hash: Schema.String,
      parents: Schema.Array(Schema.String),
      message: Schema.String,
    }),
  ),
  files: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
});

type SqlStatement = readonly [string, ...(string | number | null)[]];

const ALPHA = "entries/entry-a.json";
const BETA = "entries/entry-b.json";

// Written out by hand rather than derived from the renderer.
const alphaFile = (score: number) => `{
  "canonical": {
    "id": "101",
    "provider": "anilist"
  },
  "id": "entry-a",
  "links": [
    {
      "externalId": "101",
      "provider": "anilist",
      "sourceName": null
    },
    {
      "externalId": "kg-9",
      "provider": "kagane",
      "sourceName": "Kagane"
    }
  ],
  "list": {
    "completedAt": null,
    "notes": "reread arc 2",
    "score": ${score},
    "startedAt": "2026-01-01",
    "status": "CURRENT",
    "volumes": 3
  },
  "progress": {
    "chapter": 12.5,
    "chapterKey": "c12.5",
    "readAt": "2026-01-02T03:04:05.000Z",
    "source": "mangadex",
    "volume": null
  },
  "title": "Alpha",
  "tombstonedAt": null
}
`;

const betaFile = `{
  "canonical": {
    "id": "beta",
    "provider": "local"
  },
  "id": "entry-b",
  "links": [],
  "list": null,
  "progress": null,
  "title": "Beta",
  "tombstonedAt": "2026-01-01T00:00:00.000Z"
}
`;

describe("registry history export", () => {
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
        name: "registry-history-test",
        modules: true,
        script: output.text,
        compatibilityDate: "2026-08-28",
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: { MANIFOLD_SYNC: { className: "TestSync", useSQLite: true } },
        artifacts: { REGISTRY_HISTORY: { namespace: "manifold-test" } },
      }),
    );
    // Start the runtime here, or the first test pays for it out of its own time limit.
    await worker.ready;
  }, 60_000);

  afterAll(async () => {
    await worker?.dispose();
  });

  const dispatch = (body: unknown) =>
    worker.dispatchFetch("https://fixture.test", { method: "POST", body: toJsonText(body) });

  const sql = async (...statements: readonly SqlStatement[]): Promise<void> => {
    const response = await dispatch({ op: "sql", statements });
    expect(response.status).toBe(200);
  };

  const exportHistory = async (now: number) => {
    const response = await dispatch({ op: "export", now });
    expect(response.status).toBe(200);

    return Schema.decodeUnknownSync(RegistryHistoryResponse)(await response.json()).history;
  };

  const read = async (...paths: readonly string[]) => {
    const response = await dispatch({ op: "read", paths });
    expect(response.status).toBe(200);

    return Schema.decodeUnknownSync(ReadResponse)(await response.json());
  };

  it("creates the repo and commits one file per entry, without secrets", async () => {
    await sql(
      [
        "INSERT INTO canonical_entries (id, provider, provider_id, title, created_at, updated_at) VALUES ('entry-a', 'anilist', '101', 'Alpha', 1, 1)",
      ],
      [
        "INSERT INTO canonical_entries (id, provider, provider_id, title, created_at, updated_at, tombstoned_at) VALUES ('entry-b', 'local', 'beta', 'Beta', 1, 1, 1767225600000)",
      ],
      [
        "INSERT INTO provider_links (entry_id, provider, external_id, title, source_name, updated_at) VALUES ('entry-a', 'kagane', 'kg-9', 'Alpha', 'Kagane', 1), ('entry-a', 'anilist', '101', 'Alpha', NULL, 1)",
      ],
      [
        "INSERT INTO list_state (entry_id, status, score, notes, started_at, completed_at, volume_progress, media_list_entry_id, updated_at) VALUES ('entry-a', 'CURRENT', 8, 'reread arc 2', '2026-01-01', NULL, 3, 555, 1)",
      ],
      [
        "INSERT INTO progress_state (entry_id, chapter_key, chapter_number, volume_number, provider, source_chapter_id, read_at, version) VALUES ('entry-a', 'c12.5', 12.5, NULL, 'mangadex', 'md-chapter', 1767323045000, 4)",
      ],
      [
        "INSERT INTO oauth_tokens (provider, access_token, refresh_token, token_type, expires_at, scope, updated_at) VALUES ('mal', 'secret-access-token', 'secret-refresh-token', 'Bearer', NULL, NULL, 1)",
      ],
    );

    expect(await exportHistory(Date.UTC(2026, 11, 18, 3))).toMatchObject({
      files: 2,
      added: 2,
      changed: 0,
      removed: 0,
    });

    const repo = await read(ALPHA, BETA);
    expect(repo.files[ALPHA]).toBe(alphaFile(8));
    expect(repo.files[BETA]).toBe(betaFile);
    expect(repo.log).toHaveLength(1);
    expect(repo.log[0]?.parents).toEqual([]);
    expect(repo.log[0]?.message).toBe("Registry on 2026-12-18: 2 added, 0 changed, 0 removed");
    expect(toJsonText(repo.files)).not.toContain("secret");
  });

  it("makes no commit when only timestamps moved", async () => {
    await sql(
      ["UPDATE canonical_entries SET updated_at = 99"],
      ["UPDATE provider_links SET updated_at = 99"],
      ["UPDATE list_state SET updated_at = 99"],
    );

    expect(await exportHistory(Date.UTC(2026, 11, 19, 3))).toMatchObject({
      commit: null,
      added: 0,
      changed: 0,
      removed: 0,
    });
    expect((await read()).log).toHaveLength(1);
  });

  it("commits only the changed entry on top of the last commit", async () => {
    await sql(["UPDATE list_state SET score = 9 WHERE entry_id = 'entry-a'"]);

    const history = await exportHistory(Date.UTC(2026, 11, 20, 3));
    expect(history).toMatchObject({ added: 0, changed: 1, removed: 0 });

    const repo = await read(ALPHA, BETA);
    expect(repo.files[ALPHA]).toBe(alphaFile(9));
    expect(repo.files[BETA]).toBe(betaFile);
    expect(repo.log).toHaveLength(2);
    expect(repo.log[0]?.hash).toBe(history.commit);
    expect(repo.log[0]?.parents).toEqual([repo.log[1]?.hash]);
  });

  it("removes the file of an entry that left the registry", async () => {
    await sql(["DELETE FROM canonical_entries WHERE id = 'entry-b'"]);

    expect(await exportHistory(Date.UTC(2026, 11, 21, 3))).toMatchObject({
      files: 1,
      added: 0,
      changed: 0,
      removed: 1,
    });

    const repo = await read(ALPHA, BETA);
    expect(repo.files[BETA]).toBeNull();
    expect(repo.files[ALPHA]).toBe(alphaFile(9));
    expect(repo.log).toHaveLength(3);
  });
});
