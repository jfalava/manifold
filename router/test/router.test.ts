/** @effect-diagnostics asyncFunction:off */
import { expect, test } from "vitest";
import type { Fetcher } from "@cloudflare/workers-types";
import router from "../src/index";
import type { Env } from "../src/index";

interface RecordedRequest {
  pathname: string;
  search: string;
  method: string;
}

type BindingName = keyof Env;

interface TestEnv {
  readonly calls: {
    readonly SYNC_API: RecordedRequest[];
    readonly DOCS_WORKER: RecordedRequest[];
    readonly ADMIN: RecordedRequest[];
  };
  readonly env: Env;
}

function makeEnv(): TestEnv {
  const calls: TestEnv["calls"] = {
    SYNC_API: [],
    DOCS_WORKER: [],
    ADMIN: [],
  };

  const stub = (binding: BindingName): Fetcher => {
    const fetcher: Fetcher = {
      fetch: async (input: Request | URL | string, init?: RequestInit) => {
        const request =
          input instanceof Request
            ? input
            : new Request(input instanceof URL ? input.href : input, init);

        const url = new URL(request.url);
        calls[binding].push({
          pathname: url.pathname,
          search: url.search,
          method: request.method,
        });

        return new Response(`${binding}-ok`, { status: 200 });
      },
      // Test double only implements fetch; connect is unused by the router.
      connect: () => {
        throw new Error(`connect is not stubbed for ${binding}`);
      },
    };

    return fetcher;
  };

  return {
    calls,
    env: {
      SYNC_API: stub("SYNC_API"),
      DOCS_WORKER: stub("DOCS_WORKER"),
      ADMIN: stub("ADMIN"),
    },
  };
}

const request = (path: string) => {
  const { calls, env } = makeEnv();
  const response = router.request(path, {}, env);

  return { response, calls };
};

test("/api prefix is stripped before forwarding", async () => {
  const { response, calls } = request("https://df.example/api/v1/health");
  await response;
  expect(calls.SYNC_API.map((call) => call.pathname)).toEqual(["/v1/health"]);
});

test("bare /api forwards to root", async () => {
  const { response, calls } = request("https://df.example/api");
  await response;
  expect(calls.SYNC_API.map((call) => call.pathname)).toEqual(["/"]);
});

test("paperback paths forward to sync api with prefix stripped", async () => {
  const path = "https://df.example/paperback/extensions/0.9/stable/versioning.json";
  const { response, calls } = request(path);
  await response;
  expect(calls.SYNC_API[0]?.pathname).toBe("/extensions/0.9/stable/versioning.json");
  expect(calls.SYNC_API[0]?.search).toBe("");
});

test("known docs paths forward untouched to docs", async () => {
  for (const path of [
    "/cli",
    "/cli/",
    "/cli/pas5/",
    "/cli/login/manifold/index.md",
    "/licenses/",
    "/licenses/index.md",
  ]) {
    const { response, calls } = request(`https://df.example${path}`);
    await response;
    expect(calls.DOCS_WORKER.map((call) => call.pathname)).toEqual([path]);
  }
});

test("removed guides and lookalike CLI paths do not forward to docs", async () => {
  for (const prefix of [
    "/guides",
    "/architecture",
    "/auth",
    "/development",
    "/install",
    "/cli-old",
    "/licenses-old",
  ]) {
    for (const suffix of ["", "/", "/index.md"]) {
      const { response, calls } = request(`https://df.example${prefix}${suffix}`);
      expect((await response).status).toBe(418);
      expect(calls.DOCS_WORKER).toEqual([]);
      expect(calls.SYNC_API).toEqual([]);
      expect(calls.ADMIN).toEqual([]);
    }
  }
});

test("docs home and static assets forward to docs", async () => {
  for (const path of ["/", "/llms.txt", "/_astro/client.js", "/pagefind/pagefind.js"]) {
    const { response, calls } = request(`https://df.example${path}`);
    await response;
    expect(calls.DOCS_WORKER.map((call) => call.pathname)).toContain(path);
  }
});

test("unknown paths return 418 without hitting docs", async () => {
  const { response, calls } = request("https://df.example/blog/wp/v2/users");
  const resolved = await response;
  expect(resolved.status).toBe(418);
  expect(await resolved.text()).toBe("I'm a teapot");
  expect(calls.DOCS_WORKER).toEqual([]);
  expect(calls.SYNC_API).toEqual([]);
  expect(calls.ADMIN).toEqual([]);
});

test("/admin paths forward with prefix intact", async () => {
  const { response, calls } = request("https://df.example/admin/durable-objects");
  await response;
  expect(calls.ADMIN.map((call) => call.pathname)).toEqual(["/admin/durable-objects"]);
});

test("/device approval page forwards GET and POST to the API device route", async () => {
  const { calls, env } = makeEnv();
  await router.request("https://df.example/device?code=BCDF-GHJK", {}, env);
  await router.request(
    "https://df.example/device",
    { method: "POST", body: "code=BCDFGHJK&action=deny" },
    env,
  );
  expect(calls.SYNC_API).toEqual([
    { pathname: "/v1/oauth/device", search: "?code=BCDF-GHJK", method: "GET" },
    { pathname: "/v1/oauth/device", search: "", method: "POST" },
  ]);
  expect(calls.DOCS_WORKER).toEqual([]);
});

test("cover proxy does not long-cache an upstream error", async () => {
  const realFetch = globalThis.fetch;
  const cover = "https://df.example/mangadex-cover/0123456789abcdef/0123456789abcdef.jpg.256.jpg";

  const cacheControlFor = async (status: number) => {
    globalThis.fetch = Object.assign(async () => new Response("body", { status }), {
      preconnect: realFetch.preconnect,
    });

    const response = await router.request(cover, {}, makeEnv().env);

    return [response.status, response.headers.get("cache-control")];
  };

  try {
    expect(await cacheControlFor(200)).toEqual([
      200,
      "public, max-age=604800, stale-while-revalidate=86400",
    ]);
    // A cached 503 would otherwise pin a broken cover in the browser for a week.
    expect(await cacheControlFor(503)).toEqual([503, "no-store"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a percent-encoded mount prefix is not routed as that mount", async () => {
  for (const path of [
    "/%61dmin",
    "/%61dmin/registry",
    "/%61pi/v1/health",
    "/%70aperback/extensions",
    "/%64evice",
  ]) {
    const { response, calls } = request(`https://df.example${path}`);
    expect((await response).status).toBe(418);
    expect(calls.ADMIN).toEqual([]);
    expect(calls.SYNC_API).toEqual([]);
    expect(calls.DOCS_WORKER).toEqual([]);
  }
});

test("encoded characters after a mount are forwarded as sent", async () => {
  const api = request("https://df.example/api/v1/entries/a%2Fb%20c/list-state");
  await api.response;
  expect(api.calls.SYNC_API.map((call) => call.pathname)).toEqual([
    "/v1/entries/a%2Fb%20c/list-state",
  ]);

  const admin = request("https://df.example/admin/registry%2Fx");
  await admin.response;
  expect(admin.calls.ADMIN.map((call) => call.pathname)).toEqual(["/admin/registry%2Fx"]);
});
