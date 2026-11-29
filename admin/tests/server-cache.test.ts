import { isString } from "@manifold/json";
import { Effect } from "effect";
/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalTimers:off */
/** @effect-diagnostics newPromise:off */
import { expect, test, vi } from "vitest";

import { cachedJson } from "../src/lib/server-cache";
import type { CacheDecoder, ComputedSnapshot } from "../src/lib/server-cache";

const decodeString: CacheDecoder<string> = (value) => (isString(value) ? value : undefined);

test("a caller waiting on an in-flight computation is released when that computation dies", async () => {
  const gate = Promise.withResolvers<void>();
  let computations = 0;

  const compute = (): Effect.Effect<ComputedSnapshot<string>> => {
    computations += 1;

    return Effect.promise(() => gate.promise).pipe(
      Effect.andThen(Effect.die(new Error("loader defect"))),
    );
  };

  const owner = cachedJson("test:defect", decodeString, compute);
  const waiter = cachedJson("test:defect", decodeString, compute);

  const ownerOutcome = owner.then(
    () => "resolved",
    () => "rejected",
  );

  // Race against a timer: a waiter that never settles would hang the test runner.
  const waiterOutcome = Promise.race([
    waiter.then(
      () => "resolved",
      (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`,
    ),
    new Promise<string>((resolve) => {
      setTimeout(() => {
        resolve("still waiting");
      }, 500);
    }),
  ]);

  // The cache lookup first tries to import `cloudflare:workers`, which takes a
  // variable time under vitest's module runner: wait for the owner's loader to
  // start, then give the waiter the same margin to reach the in-flight entry.
  await vi.waitFor(() => {
    expect(computations).toBe(1);
  });
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(computations).toBe(1);

  gate.resolve();

  await expect(ownerOutcome).resolves.toBe("rejected");

  await expect(waiterOutcome).resolves.toBe(
    "rejected: Cache computation for test:defect did not complete",
  );

  // The dead computation left nothing behind: the next caller computes afresh.
  await expect(
    cachedJson("test:defect", decodeString, () =>
      Effect.succeed({ value: "fresh", cacheable: false }),
    ),
  ).resolves.toBe("fresh");
}, 2000);
