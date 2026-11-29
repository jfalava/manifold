import { describe, expect, it } from "vitest";
import { encodeResponse, RegistryEntry } from "@manifold/contract";
import { shouldAdvanceProgress, toRegistryEntry } from "../src/sync-rows.js";
import type { EntryRow, StoredProviderRow } from "../src/sync-rows.js";

const baseRow = (
  overrides: Partial<StoredProviderRow<EntryRow>> = {},
): StoredProviderRow<EntryRow> => ({
  id: "ae13e11b-9e53-45db-8d72-18b7c07bb377",
  provider: "anilist",
  provider_id: "123",
  title: "Demo Title",
  created_at: 1,
  updated_at: 2,
  tombstoned_at: null,
  ...overrides,
});

describe("toRegistryEntry", () => {
  it("encodes a healthy entry", () => {
    const entry = toRegistryEntry(baseRow(), [
      {
        provider: "anilist",
        external_id: "123",
        title: null,
        source_name: null,
        updated_at: 2,
      },
      {
        provider: "mangadex",
        external_id: "md-1",
        title: "MD",
        source_name: null,
        updated_at: 3,
      },
    ]);

    expect(() => encodeResponse(RegistryEntry, entry)).not.toThrow();
    expect(entry.providers).toHaveLength(2);
  });

  it("drops empty external ids and malformed providers but keeps unknown ones", () => {
    const entry = toRegistryEntry(baseRow(), [
      {
        provider: "mangadex",
        external_id: "",
        title: "x",
        source_name: null,
        updated_at: 1,
      },
      {
        provider: "mangadex",
        external_id: "   ",
        title: "y",
        source_name: null,
        updated_at: 1,
      },
      {
        // Intentional corrupt historical provider for sanitize coverage.
        provider: "Not A Provider",
        external_id: "z",
        title: null,
        source_name: null,
        updated_at: 1,
      },
      {
        // Providers are open: a source no code names still surfaces.
        provider: "chikari",
        external_id: "mato-seihei-no-slave",
        title: null,
        source_name: null,
        updated_at: 1,
      },
      {
        provider: "kagane",
        external_id: "hid1",
        title: "",
        source_name: null,
        updated_at: 1,
      },
    ]);

    expect(entry.providers).toEqual([
      { provider: "chikari", externalId: "mato-seihei-no-slave", updatedAt: 1 },
      { provider: "kagane", externalId: "hid1", updatedAt: 1 },
    ]);
    expect(() => encodeResponse(RegistryEntry, entry)).not.toThrow();
  });

  it("coerces empty required strings so encode never fails", () => {
    const entry = toRegistryEntry(
      baseRow({
        // Intentional corrupt provider value to verify fallback to "local".
        provider: "not-a-provider",
        provider_id: "  ",
        title: "",
      }),
      [],
    );

    expect(entry.provider).toBe("local");
    expect(entry.providerId).toBe(entry.id);
    expect(entry.title).toBe(entry.id);
    expect(() => encodeResponse(RegistryEntry, entry)).not.toThrow();
  });
});

describe("shouldAdvanceProgress", () => {
  it("keeps the furthest chapter when a read batch arrives out of order", () => {
    const current = { chapter_number: 22, read_at: 100 };

    expect(shouldAdvanceProgress(current, 1.1, 200)).toBe(false);
    expect(shouldAdvanceProgress(current, 23, 50)).toBe(true);
  });

  it("uses read time to break ties and order progress without chapter numbers", () => {
    expect(shouldAdvanceProgress({ chapter_number: 22, read_at: 100 }, 22, 99)).toBe(false);
    expect(shouldAdvanceProgress({ chapter_number: 22, read_at: 100 }, 22, 100)).toBe(true);
    expect(shouldAdvanceProgress({ chapter_number: null, read_at: 100 }, undefined, 101)).toBe(
      true,
    );
    expect(shouldAdvanceProgress({ chapter_number: 22, read_at: 100 }, undefined, 101)).toBe(false);
  });
});
