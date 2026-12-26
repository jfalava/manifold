/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics schemaSync:off */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toJsonText } from "@manifold/json/text";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { Schema } from "effect";
import { OpsListResponse, OpsSummary, SyncOp } from "@manifold/contract";

// Outbox retention: successes delete their sync_ops row instead of logging it,
// so the tables only hold actionable rows. OpsSummary additionally carries the
// shelf DLQ counts, which have no op rows of their own.
const fixture = `
import { ManifoldSync } from './src/manifold-sync.ts';
export class TestSync extends ManifoldSync {
  async alarm() {}
  async seedOp(opId, target, kind) {
    this.ctx.storage.sql.exec(
      "INSERT INTO sync_ops (op_id, target, kind, origin, payload, state, attempts, created_at, updated_at) VALUES (?, ?, ?, 'device', '{}', 'pending', 0, 1, 1)",
      opId, target, kind,
    );
  }
  async seedShelf(entryId, attempts, lastError) {
    this.ctx.storage.sql.exec(
      "INSERT INTO canonical_entries (id, provider, provider_id, title, created_at, updated_at) VALUES (?, 'local', ?, 'Retention', 1, 1) ON CONFLICT(id) DO NOTHING",
      entryId, entryId,
    );
    this.ctx.storage.sql.exec(
      "INSERT INTO md_status_queue (entry_id, created_at, attempts, last_error) VALUES (?, 1, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET attempts = excluded.attempts, last_error = excluded.last_error",
      entryId, attempts, lastError,
    );
  }
  async seedErrorFixture() {
    this.ctx.storage.sql.exec(
      "INSERT INTO canonical_entries (id, provider, provider_id, title, created_at, updated_at) VALUES ('entry-titled', 'local', 'entry-titled', 'Owari no Seraph', 1, 1)",
    );
    const insert = (opId, state, attempts, lastError, payload) => this.ctx.storage.sql.exec(
      "INSERT INTO sync_ops (op_id, target, kind, origin, payload, state, attempts, last_error, created_at, updated_at) VALUES (?, 'mal', 'mal.status', 'device', ?, ?, ?, ?, 1, 1)",
      opId, payload, state, attempts, lastError,
    );
    insert('queued', 'pending', 0, null, '{"entryId":"entry-titled"}');
    insert('retrying', 'pending', 2, 'MAL 503', '{"entryId":"entry-titled"}');
    insert('blocked', 'blocked', 5, 'Auth provider is not connected: mal', '{"entryId":"missing-entry"}');
    insert('garbled', 'blocked', 5, 'Invalid payload', 'not json');
  }
  async readAllOps() {
    return this.listOps();
  }
  async readErrorOps() {
    return this.listOps('error');
  }
  async complete(results) {
    return this.completeOps({ results });
  }
  async summary() {
    return this.opsSummary();
  }
  async seedBacklog() {
    const insert = (opId, state, lastError, createdAt, updatedAt) => this.ctx.storage.sql.exec(
      "INSERT INTO sync_ops (op_id, target, kind, origin, payload, state, attempts, last_error, created_at, updated_at) VALUES (?, 'mal', 'mal.status', 'device', '{}', ?, 0, ?, ?, ?)",
      opId, state, lastError, createdAt, updatedAt,
    );
    // The oldest rows are blocked; the earliest-inserted one failed last.
    for (let i = 1; i <= 30; i++) insert('blocked-' + i, 'blocked', 'boom-' + i, i, 1000 - i);
    for (let i = 31; i <= 280; i++) insert('pending-' + i, 'pending', null, i, i);
  }
}
export default { async fetch(request, env) {
  const input = await request.json();
  const sync = env.MANIFOLD_SYNC.getByName(input.nonce);
  if (input.op === 'seed-op') { await sync.seedOp(input.opId, input.target, input.kind); return Response.json({ ok: true }); }
  if (input.op === 'seed-shelf') { await sync.seedShelf(input.entryId, input.attempts, input.lastError); return Response.json({ ok: true }); }
  if (input.op === 'read') { return Response.json(await sync.readAllOps()); }
  if (input.op === 'seed-errors') { await sync.seedErrorFixture(); return Response.json({ ok: true }); }
  if (input.op === 'read-errors') { return Response.json(await sync.readErrorOps()); }
  if (input.op === 'complete') { return Response.json(await sync.complete(input.results)); }
  if (input.op === 'summary') { return Response.json(await sync.summary()); }
  if (input.op === 'seed-backlog') { await sync.seedBacklog(); return Response.json({ ok: true }); }
  return Response.json({ ok: false }, { status: 400 });
} };`;

const ReadResponse = Schema.Struct({ ops: Schema.Array(SyncOp) });
const CompleteResponse = Schema.Struct({ updated: Schema.Finite });

interface CompleteResult {
  readonly opId: string;
  readonly ok: boolean;
  readonly error?: string;
}

interface FixtureBody {
  readonly op: string;
  readonly nonce: string;
  readonly opId?: string;
  readonly target?: string;
  readonly kind?: string;
  readonly entryId?: string;
  readonly attempts?: number;
  readonly lastError?: string | null;
  readonly results?: readonly CompleteResult[];
}

describe("sync outbox retention and summary", () => {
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
        name: "ops-retention-test",
        modules: true,
        script: output.text,
        compatibilityDate: "2026-08-28",
        durableObjects: { MANIFOLD_SYNC: { className: "TestSync", useSQLite: true } },
      }),
    );
    // Start the runtime here, or the first test pays for it out of its own time limit.
    await worker.ready;
  }, 30_000);

  afterAll(async () => {
    await worker?.dispose();
  });

  const dispatch = (body: FixtureBody) =>
    worker.dispatchFetch("https://fixture.test", {
      method: "POST",
      body: toJsonText(body),
    });

  const seedOp = async (
    nonce: string,
    opId: string,
    target: string,
    kind: string,
  ): Promise<void> => {
    const response = await dispatch({ op: "seed-op", nonce, opId, target, kind });
    expect(response.status).toBe(200);
  };

  const seedShelf = async (
    nonce: string,
    entryId: string,
    attempts: number,
    lastError: string | null,
  ): Promise<void> => {
    const response = await dispatch({ op: "seed-shelf", nonce, entryId, attempts, lastError });
    expect(response.status).toBe(200);
  };

  const readOps = async (nonce: string): Promise<readonly SyncOp[]> => {
    const response = await dispatch({ op: "read", nonce });
    expect(response.status).toBe(200);

    return Schema.decodeUnknownSync(ReadResponse)(await response.json()).ops;
  };

  const complete = async (nonce: string, results: readonly CompleteResult[]): Promise<number> => {
    const response = await dispatch({ op: "complete", nonce, results });
    expect(response.status).toBe(200);

    return Schema.decodeUnknownSync(CompleteResponse)(await response.json()).updated;
  };

  const summarize = async (nonce: string): Promise<OpsSummary> => {
    const response = await dispatch({ op: "summary", nonce });
    expect(response.status).toBe(200);

    return Schema.decodeUnknownSync(OpsSummary)(await response.json());
  };

  it("deletes device-acknowledged ops instead of marking them completed", async () => {
    const nonce = "retention-ack";
    await seedOp(nonce, "op-ack", "anilist", "anilist.fields");
    expect(await complete(nonce, [{ opId: "op-ack", ok: true }])).toBe(1);
    expect(await readOps(nonce)).toHaveLength(0);
  });

  it("retains device-reported failures with their error", async () => {
    const nonce = "retention-fail";
    await seedOp(nonce, "op-fail", "anilist", "anilist.fields");
    expect(await complete(nonce, [{ opId: "op-fail", ok: false, error: "device 500" }])).toBe(1);
    const ops = await readOps(nonce);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ opId: "op-fail", state: "pending", attempts: 1 });
    expect(ops[0]?.lastError).toContain("device 500");
  });

  it("lists only ops that have errored, with the registry title of their entry", async () => {
    const nonce = "retention-errors";
    expect((await dispatch({ op: "seed-errors", nonce })).status).toBe(200);
    const response = await dispatch({ op: "read-errors", nonce });
    expect(response.status).toBe(200);
    const ops = Schema.decodeUnknownSync(ReadResponse)(await response.json()).ops;

    // A queued op that never failed is hidden; a pending op with an error is a retry.
    expect(ops.map((op) => [op.opId, op.state, op.entryTitle])).toEqual([
      ["garbled", "blocked", undefined],
      ["blocked", "blocked", undefined],
      ["retrying", "pending", "Owari no Seraph"],
    ]);
  });

  it("reports shelf DLQ counts alongside op states", async () => {
    const nonce = "retention-summary";
    await seedOp(nonce, "op-sum", "mal", "mal.status");
    await seedShelf(nonce, "entry-pending", 1, null);
    await seedShelf(nonce, "entry-blocked", 5, "shelf-boom");
    const summary = await summarize(nonce);
    expect(summary.total).toBe(1);
    expect(summary.states).toEqual({ pending: 1 });
    expect(summary.oldestPendingAt).toBe(1);
    expect(summary.lastFailedError).toBeNull();
    expect(summary.shelfPending).toBe(1);
    expect(summary.shelfBlocked).toBe(1);
    expect(summary.shelfLastBlockedError).toBe("shelf-boom");
  });

  it("summarizes every op, not only the newest ones", async () => {
    const nonce = "retention-backlog";
    expect((await dispatch({ op: "seed-backlog", nonce })).status).toBe(200);
    const summary = await summarize(nonce);
    expect(summary.total).toBe(280);
    expect(summary.states).toEqual({ blocked: 30, pending: 250 });
    expect(summary.oldestPendingAt).toBe(31);
    expect(summary.lastFailedError).toBe("boom-1");
  });

  it("reports how many ops match the filter when the list holds only the newest", async () => {
    const nonce = "retention-total";
    expect((await dispatch({ op: "seed-backlog", nonce })).status).toBe(200);

    const list = async (op: string) =>
      Schema.decodeUnknownSync(OpsListResponse)(await (await dispatch({ op, nonce })).json());

    const all = await list("read");
    expect(all.ops).toHaveLength(200);
    expect(all.total).toBe(280);

    const errors = await list("read-errors");
    expect(errors.ops).toHaveLength(30);
    expect(errors.total).toBe(30);
  });
});
