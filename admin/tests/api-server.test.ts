/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalJson:off */
/** @effect-diagnostics schemaSync:off */
import { Schema } from "effect";
import { describe, expect, test } from "vitest";

import { ApiFailure } from "../src/api";
import { handleApi, isApiPath } from "../src/api-server";

const ORIGIN = "https://manifold.jfa.dev";

/** The failure's message; throws unless the body is an ApiFailure. */
const failureOf = async (response: Response): Promise<string> =>
  Schema.decodeUnknownSync(ApiFailure)(await response.json()).error;

const post = (path: string, init: { origin?: string; body?: string; type?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      ...(init.origin !== undefined && { origin: init.origin }),
      ...(init.type !== undefined && { "content-type": init.type }),
    },
    ...(init.body !== undefined && { body: init.body }),
  });

describe("isApiPath", () => {
  test("leaves the AniList callback page to the app", () => {
    expect(isApiPath("/admin/api/anilist/callback")).toBe(false);
    expect(isApiPath("/admin/api/auth/anilist/token")).toBe(true);
    expect(isApiPath("/admin/api/registry")).toBe(true);
    expect(isApiPath("/admin/registry")).toBe(false);
  });
});

describe("handleApi", () => {
  test("refuses a write from another origin before it reaches an endpoint", async () => {
    const response = await handleApi(
      post("/admin/api/operations/retry", {
        origin: "https://evil.example",
        type: "application/json",
        body: JSON.stringify({ opId: "op-1" }),
      }),
    );

    expect(response.status).toBe(403);
    expect(await failureOf(response)).toBe("Cross-origin writes are not allowed");
  });

  test("refuses a write with no Origin", async () => {
    const response = await handleApi(
      post("/admin/api/operations/retry", {
        type: "application/json",
        body: JSON.stringify({ opId: "op-1" }),
      }),
    );

    expect(response.status).toBe(403);
  });

  test("refuses a same-origin body that is not JSON, as a form post would send", async () => {
    // HttpApi refuses it, not api-server.ts: every payload here is JSON.
    const response = await handleApi(
      post("/admin/api/operations/retry", { origin: ORIGIN, body: "opId=op-1" }),
    );

    expect(response.status).toBe(415);
    expect(await failureOf(response)).toBe("Expected application/json");
  });

  test("lets a bodyless same-origin write through to its endpoint", async () => {
    // The endpoint runs and fails for want of the Worker runtime: a 502 carrying the program's
    // own message, not a 415 or a refusal.
    const response = await handleApi(post("/admin/api/auth/mangadex/login", { origin: ORIGIN }));

    expect(response.status).toBe(502);
    expect(await failureOf(response)).toContain("cloudflare:workers");
  });

  test("answers a payload that fails its Schema with a JSON 400", async () => {
    const response = await handleApi(
      post("/admin/api/operations/retry", {
        origin: ORIGIN,
        type: "application/json",
        body: JSON.stringify({ opId: "" }),
      }),
    );

    expect(response.status).toBe(400);
    expect(await failureOf(response)).toBe("Invalid request");
  });

  test("serves reads without an Origin, and never lets them be cached", async () => {
    const response = await handleApi(new Request(`${ORIGIN}/admin/api/registry`));

    // The registry program reports its own failure in the body, so the read still succeeds.
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ entries: [] });
  });
});
