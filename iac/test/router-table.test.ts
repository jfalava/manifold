/** @effect-diagnostics asyncFunction:off */
import router from "@jfalava/router/worker";
import { afterEach, expect, test, vi } from "vitest";

import { createRouterTable, routerTable } from "../src/router-table";

const MANGA_ID = "32d76d19-8a05-4db0-9fc2-e0b0648fe9d0";
const FILE_ID = "e90bdc47-c8b9-4df7-b2c0-17641b645ee1";

/** Sends a request through the deployed table, to Workers that answer with what they received. */
const send = async (path: string, init?: RequestInit) => {
  const upstream = (name: string) => ({
    fetch: async (request: Request) => {
      const { pathname, search } = new URL(request.url);

      return new Response(`${name} ${request.method} ${pathname}${search}`);
    },
  });

  const response = await router.fetch(new Request(`https://manifold.example${path}`, init), {
    SYNC_API: upstream("SYNC_API"),
    DOCS_WORKER: upstream("DOCS_WORKER"),
    ADMIN: upstream("ADMIN"),
    ROUTER: routerTable,
    ROUTER_BLOCKLIST: { get: async () => null },
  });

  return `${response.status} ${await response.text()}`;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each([
  ["/api", "SYNC_API GET /"],
  ["/api/v1/registry?limit=1", "SYNC_API GET /v1/registry?limit=1"],
  ["/api/v1/entries/a%2Fb%20c/list-state", "SYNC_API GET /v1/entries/a%2Fb%20c/list-state"],
  [
    "/paperback/extensions/0.9/stable/versioning.json",
    "SYNC_API GET /extensions/0.9/stable/versioning.json",
  ],
  ["/device?code=BCDF-GHJK", "SYNC_API GET /v1/oauth/device?code=BCDF-GHJK"],
  ["/admin", "ADMIN GET /admin"],
  ["/admin/registry%2Fx", "ADMIN GET /admin/registry%2Fx"],
])("%s forwards as %s", async (path, received) => {
  expect(await send(path)).toBe(`200 ${received}`);
});

test("the device page's form post reaches the API", async () => {
  expect(await send("/device", { method: "POST", body: "action=deny" })).toBe(
    "200 SYNC_API POST /v1/oauth/device",
  );
});

test.each([
  "/",
  "/motivation",
  "/motivation/",
  "/motivation/index.md",
  "/architecture",
  "/architecture/",
  "/architecture/index.md",
  "/cli",
  "/cli/",
  "/cli/login/manifold/index.md",
  "/licenses/",
  "/og/cli.jpg",
  "/_astro/client.js",
  "/_nimbus/shiki.css",
  "/pagefind/pagefind.js",
  "/index.md",
  "/llms.txt",
  "/og.jpg",
  "/robots.txt",
  "/favicon-32x32.png",
  "/site.webmanifest",
  "/sitemap-index.xml",
])("%s reaches the docs unchanged", async (path) => {
  expect(await send(path)).toBe(`200 DOCS_WORKER GET ${path}`);
});

test.each([
  "/motivation-old",
  "/architecture-old",
  "/cli-old",
  "/licenses-old/index.md",
  "/robots.txt/x",
  "/robotsxtxt",
  "/apiary",
  "/administrator",
  "/device/x",
  "/%61dmin/registry",
])("%s is refused before any Worker", async (path) => {
  expect(await send(path)).toBe("418 I'm a teapot");
});

test("a cover thumbnail comes from MangaDex", async () => {
  const requested: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    requested.push(`${url.href} ${new Headers(init.headers).get("user-agent")}`);

    return new Response("jpeg", { headers: { "content-type": "image/jpeg" } });
  });

  for (const file of [`${FILE_ID}.jpg.512.jpg`, `${FILE_ID.toUpperCase()}.PNG.256.JPG`]) {
    expect(await send(`/mangadex-cover/${MANGA_ID}/${file}`)).toBe("200 jpeg");
  }

  const userAgent = "manifold/0.1 (+https://manifold.jfa.dev; manifold/router)";
  expect(requested).toEqual([
    `https://uploads.mangadex.org/covers/${MANGA_ID}/${FILE_ID}.jpg.512.jpg ${userAgent}`,
    `https://uploads.mangadex.org/covers/${MANGA_ID}/${FILE_ID.toUpperCase()}.PNG.256.JPG ${userAgent}`,
  ]);
});

test.each([
  `${MANGA_ID}/${FILE_ID}.jpg`,
  `${MANGA_ID}/${FILE_ID}.jpg.128.jpg`,
  `${MANGA_ID}/${FILE_ID}.webp.512.jpg`,
  `${MANGA_ID}/cover.jpg.512.jpg`,
  `not-a-uuid/${FILE_ID}.jpg.512.jpg`,
  `${MANGA_ID}/x/${FILE_ID}.jpg.512.jpg`,
  MANGA_ID,
])("cover path %s is refused", async (path) => {
  expect(await send(`/mangadex-cover/${path}`)).toBe("418 I'm a teapot");
});

test("disabling docs and admin drops their routes and uses the configured domain in cover User-Agent", async () => {
  const upstream = (name: string) => ({
    fetch: async (request: Request) => new Response(`${name} ${new URL(request.url).pathname}`),
  });

  const minimalTable = createRouterTable({
    domain: "manga.example.com",
    docs: false,
    admin: false,
  });

  const run = async (path: string) => {
    const response = await router.fetch(new Request(`https://manga.example.com${path}`), {
      SYNC_API: upstream("SYNC_API"),
      ROUTER: minimalTable,
      ROUTER_BLOCKLIST: { get: async () => null },
    });

    return response.status;
  };

  expect(await run("/api/v1/health")).toBe(200);
  expect(await run("/admin")).toBe(418);
  expect(await run("/")).toBe(418);

  const customTable = createRouterTable({ domain: "manga.example.com", docs: false, admin: true });
  let seenUserAgent = "";
  vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
    seenUserAgent = new Headers(init.headers).get("user-agent") ?? "";

    return new Response("jpeg", { headers: { "content-type": "image/jpeg" } });
  });

  const cover = await router.fetch(
    new Request(`https://manga.example.com/mangadex-cover/${MANGA_ID}/${FILE_ID}.jpg.512.jpg`),
    {
      SYNC_API: upstream("SYNC_API"),
      ADMIN: upstream("ADMIN"),
      ROUTER: customTable,
      ROUTER_BLOCKLIST: { get: async () => null },
    },
  );
  expect(cover.status).toBe(200);
  expect(seenUserAgent).toBe("manifold/0.1 (+https://manga.example.com; manifold/router)");
});
