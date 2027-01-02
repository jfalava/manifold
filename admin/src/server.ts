/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics globalDate:off */
/** @effect-diagnostics globalConsole:off */
/**
 * The admin's Worker: Access, then the admin API, then the browser app's files.
 *
 * manifold-admin is only reached through the edge router's service binding
 * (`env.ADMIN.fetch`). That path always invokes this Worker (platform
 * assets-first routing is skipped), so the app's files are fetched from the
 * ASSETS binding here.
 *
 * Try the request path as-is (Vite `base: "/admin/"` keys), then the same path
 * with the mount stripped (the upload manifest is un-prefixed). Any other page
 * path gets index.html, and the app's router draws the page.
 *
 * Only GET/HEAD hit ASSETS, with requests that carry no body: `new Request(url,
 * request)` shares the body stream, and ASSETS.fetch would consume it.
 */
import { handleApi, isApiPath } from "./api-server";
import { createAccessVerifier, fetchAccessKeySet } from "./lib/access-auth";

const MOUNT = "/admin";

function withPathname(request: Request, pathname: string): Request {
  const url = new URL(request.url);
  url.pathname = pathname;

  return new Request(url.toString(), {
    method: request.method,
    headers: request.headers,
    redirect: "manual",
  });
}

async function fetchAsset(assets: Fetcher, request: Request, pathname: string) {
  const candidates = [pathname];

  if (pathname === MOUNT || pathname.startsWith(`${MOUNT}/`)) {
    candidates.push(pathname.slice(MOUNT.length) || "/");
  }

  for (const candidate of candidates) {
    const response = await assets.fetch(withPathname(request, candidate));

    // A real file, or the asset layer's redirect. 404 tries the next candidate.
    if (response.status < 400) {
      return response;
    }
  }

  return null;
}

/** A page of the app, not a file: its last segment has no extension. */
const isPagePath = (pathname: string) => !/\.[^/]+$/u.test(pathname);

async function serveApp(request: Request, assets: Fetcher | undefined): Promise<Response> {
  if (assets === undefined || (request.method !== "GET" && request.method !== "HEAD")) {
    return new Response("Not Found", { status: 404 });
  }

  const { pathname } = new URL(request.url);
  const file = await fetchAsset(assets, request, pathname);

  if (file !== null) {
    return file;
  }

  const page = isPagePath(pathname) ? await fetchAsset(assets, request, `${MOUNT}/`) : null;

  return page ?? new Response("Not Found", { status: 404 });
}

type AccessVerifier = ReturnType<typeof createAccessVerifier>;

const verifiers = new Map<string, AccessVerifier>();

const verifierFor = (issuer: string | undefined, audience: string | undefined): AccessVerifier => {
  const normalizedIssuer = issuer?.trim() ?? "";
  const normalizedAudience = audience?.trim() ?? "";
  const key = `${normalizedIssuer}\0${normalizedAudience}`;
  const existing = verifiers.get(key);

  if (existing !== undefined) {
    return existing;
  }

  const created = createAccessVerifier(() => fetchAccessKeySet(normalizedIssuer), {
    issuer: normalizedIssuer,
    audience: normalizedAudience,
  });
  verifiers.set(key, created);

  return created;
};

export default {
  async fetch(request, env) {
    // Local dev has no Access in front of it. Every built Worker checks, assets included.
    if (!import.meta.env.DEV) {
      const verifyAccess = verifierFor(env.CF_ACCESS_ISSUER, env.CF_ACCESS_AUDIENCE);
      const access = await verifyAccess(
        request.headers.get("cf-access-jwt-assertion"),
        Date.now() / 1000,
      );

      if (!access.ok) {
        console.warn(`admin request refused: ${access.reason}`);

        return new Response("Forbidden", {
          status: 403,
          headers: { "cache-control": "no-store" },
        });
      }
    }

    if (isApiPath(new URL(request.url).pathname)) {
      return handleApi(request);
    }

    return serveApp(request, env.ASSETS);
  },
} satisfies ExportedHandler<Cloudflare.Env>;
