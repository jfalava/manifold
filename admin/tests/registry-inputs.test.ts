import { Option, Schema } from "effect";
import { expect, test } from "vitest";

import {
  BindProviderInput,
  DisconnectAuthInput,
  ImportAniListTokenInput,
  LoadMangaDexLibraryInput,
  LoadMangaDexStatsInput,
  RetryOpInput,
  SaveListStateInput,
  SetMangaDexStatusInput,
  UnlinkProviderInput,
} from "../src/lib/registry-inputs";

const MANGADEX_ID = "a1c7c817-4e59-43b7-9365-09675a149a6f";

/** What the admin API's payload decoding keeps of an input, or None when it refuses it. */
const decode = <A>(schema: Schema.ConstraintDecoder<A>, input: unknown) =>
  Schema.decodeUnknownOption(schema)(input);

test("a provider that would change the API path is refused", () => {
  expect(decode(UnlinkProviderInput, { entryId: "e1", provider: "mangadex" })).toEqual(
    Option.some({ entryId: "e1", provider: "mangadex" }),
  );

  for (const provider of ["../../ops", "mal/extra", "mal?x=1", "mal#x", "MAL", ""]) {
    expect(decode(UnlinkProviderInput, { entryId: "e1", provider })).toEqual(Option.none());
    expect(decode(BindProviderInput, { entryId: "e1", provider, externalId: "1" })).toEqual(
      Option.none(),
    );
  }
});

test("a MangaDex id that is not a UUID is refused", () => {
  expect(decode(SetMangaDexStatusInput, { mangaDexId: MANGADEX_ID, status: "unset" })).toEqual(
    Option.some({ mangaDexId: MANGADEX_ID, status: "unset" }),
  );

  for (const mangaDexId of ["../library", `${MANGADEX_ID}/../x`, `${MANGADEX_ID}?x=1`, ""]) {
    expect(decode(SetMangaDexStatusInput, { mangaDexId, status: "reading" })).toEqual(
      Option.none(),
    );
  }

  expect(decode(SetMangaDexStatusInput, { mangaDexId: MANGADEX_ID, status: "finished" })).toEqual(
    Option.none(),
  );
});

test("a list-state patch keeps only the declared fields", () => {
  expect(
    decode(SaveListStateInput, {
      entryId: "e1",
      status: "reading",
      score: 8,
      origin: "tracker",
      appliedRemotely: true,
    }),
  ).toEqual(Option.some({ entryId: "e1", status: "reading", score: 8 }));

  expect(decode(SaveListStateInput, { entryId: "e1", status: "finished" })).toEqual(Option.none());
  expect(decode(SaveListStateInput, { entryId: "e1", score: "8" })).toEqual(Option.none());
  expect(decode(SaveListStateInput, { status: "reading" })).toEqual(Option.none());
});

test("inputs of the wrong shape are refused before any API call", () => {
  expect(decode(RetryOpInput, { opId: "" })).toEqual(Option.none());
  expect(decode(RetryOpInput, { opId: 7 })).toEqual(Option.none());
  expect(decode(RetryOpInput, null)).toEqual(Option.none());
  expect(decode(LoadMangaDexLibraryInput, { status: "all" })).toEqual(Option.none());
  expect(decode(LoadMangaDexStatsInput, { ids: [MANGADEX_ID, 3] })).toEqual(Option.none());
  expect(decode(ImportAniListTokenInput, { accessToken: 1 })).toEqual(Option.none());
  expect(decode(DisconnectAuthInput, { provider: "kagane" })).toEqual(Option.none());

  expect(decode(LoadMangaDexLibraryInput, {})).toEqual(Option.some({}));
  expect(decode(DisconnectAuthInput, { provider: "mal" })).toEqual(
    Option.some({ provider: "mal" }),
  );
});
