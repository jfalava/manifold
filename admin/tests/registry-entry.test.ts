import type { ListState } from "@manifold/contract";
import { expect, test } from "vitest";

import {
  changesOf,
  describeChange,
  describeEvent,
  draftOf,
  patchOf,
} from "../src/lib/registry-entry";

const state: ListState = {
  entryId: "entry-1",
  status: "reading",
  score: 8,
  volumeProgress: 4,
  startedAt: "2024-03-01",
  notes: "Paused at the arc break",
  updatedAt: 0,
};

test("Save sends the changed fields only, and null for one emptied", () => {
  const draft = { ...draftOf(state), score: "9", volumes: "", completedAt: " 2025-01-02 " };

  expect(patchOf("entry-1", state, draft)).toEqual({
    entryId: "entry-1",
    score: 9,
    volumeProgress: null,
    completedAt: "2025-01-02",
  });
  expect(patchOf("entry-1", state, draftOf(state))).toEqual({ entryId: "entry-1" });
  expect(patchOf("entry-1", state, { ...draftOf(state), status: "" })).toEqual({
    entryId: "entry-1",
    status: null,
  });
});

test("Save is refused while a field holds what the API would refuse", () => {
  for (const change of [
    { volumes: "2.5" },
    { volumes: "-1" },
    { score: "nine" },
    { startedAt: "March" },
  ]) {
    expect(patchOf("entry-1", state, { ...draftOf(state), ...change })).toBeUndefined();
  }
  // A score is not a whole number on every scale.
  expect(patchOf("entry-1", state, { ...draftOf(state), score: "7.5" })).toEqual({
    entryId: "entry-1",
    score: 7.5,
  });
});

test("the summary words each change against what is stored", () => {
  const draft = {
    ...draftOf(state),
    status: "completed",
    score: "9",
    volumes: "",
    notes: "Done",
  };

  expect(changesOf(state, draft).map(describeChange)).toEqual([
    "status Reading → Completed",
    "score 8 → 9",
    "volumes cleared",
    "notes edited",
  ]);
  expect(changesOf(undefined, { ...draftOf(undefined), score: "6" }).map(describeChange)).toEqual([
    "score — → 6",
  ]);
});

test("History words list events from their detail", () => {
  const event = (kind: string, detail: Record<string, string | number | null>) => ({
    id: 1,
    entryId: "entry-1",
    kind,
    origin: "admin" as const,
    detail,
    createdAt: 0,
  });

  expect(
    describeEvent(
      event("list.state", { status: "on_hold", score: null, notes: "x", origin: "admin" }),
    ),
  ).toBe("status On hold, score cleared, notes edited");
  expect(describeEvent(event("link.set", { provider: "mangadex", externalId: "md-1" }))).toBe(
    "MangaDex md-1",
  );
  expect(describeEvent(event("list.nuke", { anilistId: "30002" }))).toBe("AniList 30002 deleted");
  expect(describeEvent(event("list.nuke", {}))).toBe("");
});
