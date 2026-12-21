import type { Effect } from "effect";
import type { Env } from "../types";

/** DO state passed into free-function sync modules. */
export type SyncHost = {
  ctx: DurableObjectState;
  env: Env;
  /** Spaces every MangaDex request this object sends; see createMangaDexThrottle. */
  mdThrottle: Effect.Effect<void>;
  /** For each MangaDex status read in progress, the statuses set since it began. */
  mdStatusReads: Set<Map<string, string>>;
};

/** Statement runner slice of `SqlStorage`; real `ctx.storage.sql` satisfies it. */
export interface SqlExec {
  exec<T extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: SqlStorageValue[]
  ): { toArray(): T[] };
}

/** Host for modules that only run SQL and read env (migrations, Manifold OAuth). */
export type SqlHost = {
  ctx: { storage: { sql: SqlExec } };
  env: Env;
};
