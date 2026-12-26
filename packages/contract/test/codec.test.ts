/** @effect-diagnostics schemaSync:off */
import { describe, expect, it } from "vitest";
import { Effect, Result, Schema } from "effect";
import {
  RegistryEntry,
  ResponseDecodeError,
  SetListStateInput,
  decodeResponse,
  decodeResponseEffect,
  encodeResponse,
} from "../src/index";

const sampleEntry = {
  id: "11111111-1111-1111-1111-111111111111",
  provider: "anilist" as const,
  providerId: "42",
  title: "Demo",
  createdAt: 1,
  updatedAt: 2,
  providers: [
    {
      provider: "anilist" as const,
      externalId: "42",
      updatedAt: 2,
    },
  ],
};

describe("encodeResponse", () => {
  it("encodes a registry entry", () => {
    const wire = encodeResponse(RegistryEntry, sampleEntry);
    expect(wire).toEqual(sampleEntry);
  });
});

describe("decodeResponse", () => {
  it("decodes a valid body", () => {
    expect(decodeResponse(RegistryEntry, sampleEntry, "entry")).toEqual(sampleEntry);
  });

  it("throws a labeled error on garbage", () => {
    expect(() => decodeResponse(RegistryEntry, { nope: true }, "entry")).toThrow(
      ResponseDecodeError,
    );
    expect(() => decodeResponse(RegistryEntry, { nope: true }, "entry")).toThrow(
      "Response decode failed (entry)",
    );
  });

  it("decodeResponseEffect fails with ResponseDecodeError on garbage", () => {
    const result = Effect.runSync(
      Effect.result(decodeResponseEffect(RegistryEntry, { nope: true }, "entry")),
    );

    const failure = Result.isFailure(result) ? result.failure : undefined;
    expect(failure).toBeInstanceOf(ResponseDecodeError);
    expect(failure?.label).toBe("entry");
  });
});

describe("SetListStateInput", () => {
  const decode = Schema.decodeUnknownSync(SetListStateInput);

  // AniList stores volumes read as a whole number, so any other value becomes
  // an op that fails on every drain until it is blocked.
  it.each([
    [1.5, "Expected an integer"],
    [-2, "Expected a value greater than or equal to 0"],
  ])("refuses the volume progress %s", (volumeProgress, message) => {
    expect(() => decode({ volumeProgress })).toThrow(message);
  });

  it.each([0, 12, null])("accepts the volume progress %s", (volumeProgress) => {
    expect(decode({ volumeProgress })).toEqual({ volumeProgress });
  });
});
