import type { RegistryListEntry } from "@manifold/contract";
import { expect, test } from "vitest";

import { matchesRegistryFilters, typedCondition } from "../src/lib/registry-filters";
import type { RegistryFilter } from "../src/lib/registry-filters";

const link = (provider: string, externalId: string, sourceName?: string) => ({
  provider,
  externalId,
  updatedAt: 0,
  ...(sourceName !== undefined && { sourceName }),
});

const entry = (
  id: string,
  providers: ReadonlyArray<string>,
  extra: Partial<RegistryListEntry> = {},
): RegistryListEntry => ({
  id,
  title: "The Long Journey",
  provider: "anilist",
  providerId: "42",
  createdAt: 0,
  updatedAt: 0,
  providers: providers.map((provider) => link(provider, `${provider}-${id}`)),
  state: { entryId: id, status: "reading", updatedAt: 0 },
  ...extra,
});

const entries = [
  entry("al-only", ["anilist"]),
  entry("mal-only", ["mal"]),
  entry("al-mal", ["anilist", "mal"]),
  entry("al-mal-md", ["anilist", "mal", "mangadex"]),
  entry("none", []),
  entry("source-only", ["kagane"]),
  entry("hold", ["anilist"], {
    state: { entryId: "hold", status: "on_hold", updatedAt: 0 },
  }),
  entry("no-status", ["anilist"], { state: undefined }),
  entry("tomb", ["anilist"], { tombstoned: true }),
];

const shown = (filters: ReadonlyArray<RegistryFilter>, text = "") =>
  entries.flatMap((row) => (matchesRegistryFilters(row, text, filters) ? [row.id] : []));

test("has matches any provider picked, missing all of them, and they combine with AND", () => {
  expect(
    shown([
      { key: "has", value: "anilist" },
      { key: "has", value: "mal" },
    ]),
  ).toEqual(["al-only", "mal-only", "al-mal", "al-mal-md", "hold", "no-status"]);
  expect(
    shown([
      { key: "missing", value: "mal" },
      { key: "missing", value: "mangadex" },
    ]),
  ).toEqual(["al-only", "none", "source-only", "hold", "no-status"]);
  expect(
    shown([
      { key: "has", value: "anilist" },
      { key: "missing", value: "mangadex" },
      { key: "status", value: "reading" },
    ]),
  ).toEqual(["al-only", "al-mal"]);
  // A reader source isn't a tracker: an entry seen only on Kagane is on no tracker.
  expect(shown([{ key: "missing", value: "all" }])).toEqual(["none", "source-only"]);
});

test("a contradiction matches nothing instead of being refused", () => {
  expect(
    shown([
      { key: "has", value: "mal" },
      { key: "missing", value: "mal" },
    ]),
  ).toEqual([]);
});

test("tombstoned entries show only once status:tombstoned is picked", () => {
  expect(shown([])).not.toContain("tomb");
  expect(shown([{ key: "has", value: "anilist" }])).not.toContain("tomb");
  expect(shown([{ key: "status", value: "tombstoned" }])).toEqual(["tomb"]);
  expect(
    shown([
      { key: "status", value: "tombstoned" },
      { key: "status", value: "unset" },
    ]),
  ).toEqual(["no-status", "tomb"]);
});

test("text matches the title, the start of the id, external ids and sources, and skips typed conditions", () => {
  const row = entry("entry-orbit", [], {
    providers: [link("kagane", "KG-42", "Archive North")],
  });

  for (const text of ["long JOURNEY", "ENTRY-orb", "kg-4", "ARCHIVE north", "journey has:mal"]) {
    expect(matchesRegistryFilters(row, text, [])).toBe(true);
  }

  for (const text of ["orbit", "not here"]) {
    expect(matchesRegistryFilters(row, text, [])).toBe(false);
  }
});

test("a space picks a typed condition once its prefix names one option", () => {
  expect(typedCondition("status:tomb ")).toEqual({
    key: "status",
    value: "tombstoned",
    text: "",
  });
  expect(typedCondition("frieren miss:al ")).toEqual({
    key: "missing",
    value: "all",
    text: "frieren ",
  });
  expect(typedCondition("status:no ")).toMatchObject({ value: "unset" });
  // MAL and MangaDex; Reading and Re-reading. Reader sources aren't options.
  expect(typedCondition("has:ma ")).toBeUndefined();
  expect(typedCondition("has:mang ")).toMatchObject({ value: "mangadex" });
  expect(typedCondition("has:kag ")).toBeUndefined();
  expect(typedCondition("status:re ")).toBeUndefined();
  expect(typedCondition("status:rea ")).toMatchObject({ value: "reading" });
  // Still being typed, or not a condition.
  expect(typedCondition("status:tomb")).toBeUndefined();
  expect(typedCondition("ratio:x ")).toBeUndefined();
});
