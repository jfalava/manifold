import type { SyncOp } from "@manifold/contract";
import { expect, test } from "vitest";

import { describeOp, errorStateOf } from "../src/lib/operations";

const op = (kind: SyncOp["kind"], payload: SyncOp["payload"], state: SyncOp["state"]): SyncOp => ({
  id: 1,
  opId: "op-1",
  target: "anilist",
  kind,
  origin: "admin",
  payload,
  state,
  attempts: 2,
  createdAt: 0,
  updatedAt: 0,
});

test("an op reads as what it was sent to do, from its payload", () => {
  expect(
    describeOp(
      op(
        "anilist.fields",
        { entryId: "e", anilistId: "30002", status: "on_hold", score: 9 },
        "failed",
      ),
    ),
  ).toBe("AniList 30002: status On hold, score 9");
  expect(describeOp(op("anilist.delete", { entryId: "e", anilistId: "1" }, "failed"))).toBe(
    "Delete AniList 1 from the list",
  );
  expect(
    describeOp(
      op(
        "mal.status",
        { entryId: "e", backupIdentity: { anilistId: "1", titles: [], malId: "40835" } },
        "blocked",
      ),
    ),
  ).toBe("Back up the status to MAL 40835");
  expect(
    describeOp(
      op("mal.status", { entryId: "e", backupIdentity: { anilistId: "1", titles: [] } }, "blocked"),
    ),
  ).toBe("Back up the status to MAL, matched by title");
});

test("a pending op with an error reads as retrying", () => {
  expect(errorStateOf(op("mangadex.read", {}, "pending"))).toBe("retrying");
  expect(errorStateOf(op("mangadex.read", {}, "blocked"))).toBe("blocked");
});
