import { expect, test } from "vitest";

import {
  beginAniListAuthorize,
  consumeAniListAuthorize,
  readAniListCallback,
} from "../src/lib/anilist-authorize";

const tabStorage = () => {
  const items = new Map<string, string>();

  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
};

const MINUTE = 60_000;

test("a tab that never pressed Authorize cannot import a token", () => {
  expect(consumeAniListAuthorize(tabStorage(), 5 * MINUTE)).toBe(false);
});

test("an authorization is accepted once, so replaying the callback link fails", () => {
  const storage = tabStorage();

  beginAniListAuthorize(storage, 5 * MINUTE);

  expect(consumeAniListAuthorize(storage, 6 * MINUTE)).toBe(true);
  expect(consumeAniListAuthorize(storage, 6 * MINUTE)).toBe(false);
});

test("an authorization expires after ten minutes", () => {
  const fresh = tabStorage();
  const stale = tabStorage();

  beginAniListAuthorize(fresh, 0);
  beginAniListAuthorize(stale, 0);

  expect(consumeAniListAuthorize(fresh, 10 * MINUTE)).toBe(true);
  expect(consumeAniListAuthorize(stale, 10 * MINUTE + 1)).toBe(false);
});

test("a mark that is not a past timestamp is rejected", () => {
  const future = tabStorage();
  const junk = tabStorage();

  beginAniListAuthorize(future, 20 * MINUTE);
  junk.setItem("manifold:anilist-authorize-started-at", "soon");

  expect(consumeAniListAuthorize(future, 10 * MINUTE)).toBe(false);
  expect(consumeAniListAuthorize(junk, 10 * MINUTE)).toBe(false);
});

test("the callback imports the token only in the tab that pressed Authorize", () => {
  const started = tabStorage();
  beginAniListAuthorize(started, 0);

  expect(readAniListCallback("#access_token=abc&expires_in=31536000", started, MINUTE)).toEqual({
    kind: "token",
    accessToken: "abc",
    expiresIn: 31_536_000,
  });
  expect(readAniListCallback("#access_token=abc", tabStorage(), MINUTE).kind).toBe("refused");
});

test("the callback spends the mark even when AniList refused, so a later link cannot use it", () => {
  const storage = tabStorage();
  beginAniListAuthorize(storage, 0);

  expect(readAniListCallback("#error=access_denied&hint=User+denied", storage, MINUTE)).toEqual({
    kind: "refused",
    message: "access_denied: User denied",
  });
  expect(readAniListCallback("#access_token=abc", storage, MINUTE).kind).toBe("refused");
});

test("the callback leaves out an expiry that is not a positive number", () => {
  const storage = tabStorage();
  beginAniListAuthorize(storage, 0);

  expect(readAniListCallback("access_token=abc&expires_in=soon", storage, MINUTE)).toEqual({
    kind: "token",
    accessToken: "abc",
  });
});
