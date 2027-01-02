import type { RouterConfigFor, Upstream } from "@jfalava/router";

import { loadDeployConfig } from "./deploy-config";

/** Docs files at the root, each accepted by its exact name. */
const DOCS_FILES = [
  "/index.md",
  "/index.mdx",
  "/404",
  "/404.html",
  "/llms.txt",
  "/llms-full.txt",
  "/robots.txt",
  "/og.jpg",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/android-chrome-192x192.png",
  "/android-chrome-512x512.png",
  "/site.webmanifest",
  "/sitemap-0.xml",
  "/sitemap-index.xml",
];

const exactly = (path: string) => `^${path.replaceAll(".", String.raw`\.`)}$`;

/**
 * A MangaDex manga id and a 256 or 512 px thumbnail, `<uuid>.png.512.jpg`. An original,
 * `<uuid>.png`, does not match: the admin only asks for thumbnails. Patterns take no flags, so
 * both letter cases are written out.
 */
const COVER_THUMBNAIL = String.raw`^/[0-9a-fA-F-]{16,64}/[0-9a-fA-F-]{16,64}\.([jJ][pP][gG]|[pP][nN][gG]|[gG][iI][fF])(\.(256|512))?\.[jJ][pP][gG]$`;

export type RouterTableOptions = {
  readonly domain?: string;
  readonly docs?: boolean;
  readonly admin?: boolean;
};

type ManifoldRouterTable = RouterConfigFor<Record<"SYNC_API" | "DOCS_WORKER" | "ADMIN", Upstream>>;

/** Builds the route table `@jfalava/router` follows for one Manifold deployment. */
export const createRouterTable = (options: RouterTableOptions = {}): ManifoldRouterTable => {
  const docs = options.docs ?? true;
  const admin = options.admin ?? true;
  const domain = options.domain?.trim();
  const home =
    domain !== undefined && domain.length > 0 ? `https://${domain}` : "https://manifold.local";

  return {
    routes: [
      { path: "/api", binding: "SYNC_API", upstreamPath: "/" },
      { path: "/paperback", binding: "SYNC_API", upstreamPath: "/" },
      // The CLI's device-grant approval page (RFC 8628 verification_uri) lives in the API.
      { path: "/device", exact: true, binding: "SYNC_API", upstreamPath: "/v1/oauth/device" },
      ...(admin
        ? ([
            { path: "/admin", binding: "ADMIN" },
            {
              // MangaDex serves a placeholder for an image hotlinked from another domain
              // (api.mangadex.org/docs/2-limitations), so the admin's covers load through here.
              path: "/mangadex-cover",
              proxy: {
                origin: "https://uploads.mangadex.org",
                path: "/covers",
                allowedPathPatterns: [COVER_THUMBNAIL],
                userAgent: `manifold/0.1 (+${home}; manifold/router)`,
                cacheSeconds: 604_800,
              },
            },
          ] as const)
        : []),
      ...(docs
        ? ([
            {
              // The docs. A path missing here gets a 418 without reaching the docs Worker, so a new
              // top-level page or root file needs its entry.
              path: "/",
              binding: "DOCS_WORKER",
              allowedPathPrefixes: [
                "/",
                "/motivation",
                "/architecture",
                "/cli",
                "/licenses",
                "/og",
                "/_astro",
                "/_nimbus",
                "/pagefind",
                "/fonts",
              ],
              allowedPathPatterns: DOCS_FILES.map(exactly),
            },
          ] as const)
        : []),
    ],
  };
};

const activeDeploy = loadDeployConfig();

/** The route table for the active deployment config (`iac/manifold.deploy.json`). */
export const routerTable: ManifoldRouterTable = createRouterTable({
  ...(activeDeploy.domain !== undefined ? { domain: activeDeploy.domain } : null),
  docs: activeDeploy.docs,
  admin: activeDeploy.admin,
});
