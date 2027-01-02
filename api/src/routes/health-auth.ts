import { Effect } from "effect";
import {
  AuthConnection,
  AuthConnectionsResponse,
  AuthDisconnectedResponse,
  ErrorBody,
  HealthResponse,
  OAuthStart,
} from "@manifold/contract";
import { isJsonObject, isString, numberField } from "@manifold/json";
import { ANILIST_OAUTH_CLIENT_ID } from "@manifold/paperback-runtime";
import {
  adminOAuthReturnPath,
  authProvider,
  jsonEncoded,
  oauthProvider,
  oauthRedirectUri,
  parseJson,
  publicSiteOrigin,
  resolveRedirectBase,
  tryPromise,
} from "../http";
import type { RouteContext, RouteEffect } from "../http";
import { createRandomValue } from "../oauth";

// Served with a nonce-only Content-Security-Policy: a nonce covers the style
// and script elements but not inline handlers or style attributes, so the
// buttons are wired with addEventListener and toggled with the hidden attribute.
const anilistDevicePage = (authorizeUrl: string, nonce: string): string => `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style nonce="${nonce}">
 body{font-family:-apple-system,sans-serif;padding:20px;max-width:480px;margin:0 auto}
 h3{margin:0 0 12px}
 #token{width:100%;height:110px;font-family:monospace;font-size:13px;padding:10px;
        border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box;background:#f8fafc}
 button{display:block;width:100%;padding:14px;border:none;border-radius:10px;
        font-size:16px;font-weight:600;margin-top:12px;color:#fff;background:#2563eb}
 button.secondary{background:#64748b}
 button:disabled{opacity:.5}
 small{color:#64748b;display:block;margin-top:10px}
 [hidden]{display:none}
</style></head>
<body>
<h3>AniList token capture</h3>
<p id="status">Reading token from URL…</p>
<textarea id="token" readonly placeholder="Your token will appear here"></textarea>
<button id="copy" hidden>Copy token</button>
<button id="start" data-authorize-url="${authorizeUrl}" hidden>Connect AniList</button>
<p id="copy-hint" hidden><small>Paste this into manifold: tracker → Settings → AniList token (or the privatize script).</small></p>
<script nonce="${nonce}">
  var m = location.hash.match(/access_token=([^&]+)/);
  var start = document.getElementById("start");
  if (m) {
    document.getElementById("token").value = decodeURIComponent(m[1]);
    document.getElementById("status").textContent = "Token captured.";
    document.getElementById("copy").hidden = false;
    document.getElementById("copy-hint").hidden = false;
    document.getElementById("copy").textContent = "Copy token";
  } else {
    document.getElementById("status").textContent = "No token yet — start the authorization below.";
    start.hidden = false;
  }
  document.getElementById("copy").addEventListener("click", copyToken);
  start.addEventListener("click", function () { location.href = start.dataset.authorizeUrl; });
  function copyToken() {
    var box = document.getElementById("token");
    var done = function () {
      var b = document.getElementById("copy");
      b.textContent = "Copied ✓";
      setTimeout(function () { b.textContent = "Copy token"; }, 2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(box.value).then(done).catch(function () { legacyCopy(box); done(); });
    } else {
      legacyCopy(box); done();
    }
  }
  function legacyCopy(box) {
    box.focus(); box.select(); box.setSelectionRange(0, 999999);
    try { document.execCommand("copy"); } catch (e) {}
  }
</script>
</body></html>`;

const anilistImplicitReturnPage = (nonce: string): string => `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Returning to admin…</title></head>
<body><p>Returning to the admin credentials page…</p>
<script nonce="${nonce}">location.replace("/admin/credentials" + location.hash)</script>
<p><a href="/admin/credentials">Continue if you are not redirected.</a></p>
</body></html>`;

/**
 * Both pages handle an AniList token in the URL fragment, so they are never
 * cached, send no referrer and run only the code this response carries.
 */
const tokenPageResponse = (page: (nonce: string) => string): Response => {
  const nonce = createRandomValue(16);

  return new Response(page(nonce), {
    headers: {
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
};

export const handleHealth = (ctx: RouteContext): RouteEffect =>
  Effect.sync(() => {
    if (ctx.request.method === "GET" && ctx.url.pathname === "/health") {
      return jsonEncoded(HealthResponse, {
        ok: true as const,
        environment: ctx.env.ENVIRONMENT,
      });
    }

    return null;
  });

export const handleAuth = (ctx: RouteContext): RouteEffect =>
  Effect.gen(function* () {
    const { path, request, env, url } = ctx;

    if (
      request.method === "GET" &&
      path.length === 4 &&
      path[0] === "v1" &&
      path[1] === "auth" &&
      path[2] === "anilist" &&
      path[3] === "device"
    ) {
      // Single-sourced with the tracker (memory 1067): the Worker app (49060,
      // registered callback https://anilist.co/api/v2/oauth/pin) uses
      // client_id + response_type=token only. The CLI app (49218) redirects
      // to localhost and must never be used here.
      const trackerClientId = env.ANILIST_TRACKER_CLIENT_ID?.trim() || ANILIST_OAUTH_CLIENT_ID;
      const authorizeUrl =
        `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(trackerClientId)}` +
        `&response_type=token`;

      return tokenPageResponse((nonce) => anilistDevicePage(authorizeUrl, nonce));
    }

    if (path[0] !== "v1" || path[1] !== "auth") {
      return null;
    }

    const redirectBase = yield* tryPromise(() => resolveRedirectBase(env));

    if (path.length === 2 && request.method === "GET") {
      const sync = env.MANIFOLD_SYNC.getByName("default");

      return jsonEncoded(
        AuthConnectionsResponse,
        yield* tryPromise(() => sync.listAuthConnections()),
      );
    }

    const provider = authProvider(path[2]);

    if (!provider) {
      return jsonEncoded(ErrorBody, { error: "Unknown auth provider" }, 404);
    }

    const sync = env.MANIFOLD_SYNC.getByName("default");

    if (
      provider === "mangadex" &&
      path.length === 4 &&
      path[3] === "login" &&
      request.method === "POST"
    ) {
      return jsonEncoded(AuthConnection, yield* tryPromise(() => sync.loginMangaDex()));
    }

    // Browser-minted bearer (AniList implicit / paste). Worker never exchanges
    // the code — AniList returns 403 on CF egress for token + GraphQL.
    if (
      provider === "anilist" &&
      path.length === 4 &&
      path[3] === "token" &&
      request.method === "POST"
    ) {
      const body = yield* parseJson(request);

      if (!isJsonObject(body) || !isString(body.accessToken)) {
        return jsonEncoded(ErrorBody, { error: "Body must include accessToken string" }, 400);
      }

      const accessToken = body.accessToken.trim();

      if (!accessToken) {
        return jsonEncoded(ErrorBody, { error: "accessToken is empty" }, 400);
      }

      const expiresIn = numberField(body, "expiresIn");

      return jsonEncoded(
        AuthConnection,
        yield* tryPromise(() =>
          sync.importAuthToken(
            "anilist",
            accessToken,
            expiresIn !== undefined && expiresIn > 0 ? expiresIn : undefined,
          ),
        ),
      );
    }

    const oauth = oauthProvider(provider);

    if (oauth && path.length === 4 && path[3] === "start" && request.method === "GET") {
      const returnPath = adminOAuthReturnPath(url.searchParams.get("return"));

      const start = yield* tryPromise(() =>
        sync.createOAuthSession(oauth, oauthRedirectUri(oauth, redirectBase), returnPath),
      );

      // Browser navigation (curl -I / Paperback) keeps the 302. Admin's
      // server fn asks for JSON so it can hand the URL to window.location.
      const accept = request.headers.get("accept") ?? "";

      if (accept.includes("application/json")) {
        return jsonEncoded(OAuthStart, start);
      }

      return new Response(null, {
        status: 302,
        headers: {
          location: start.authorizationUrl,
          "cache-control": "no-store",
        },
      });
    }

    if (oauth && path.length === 4 && path[3] === "callback" && request.method === "GET") {
      const state = url.searchParams.get("state");
      const error = url.searchParams.get("error");

      if (!state) {
        // No state + no code means an OAuth *implicit* return (the admin
        // app's migration flow): the access_token lives in the URL
        // fragment, which never reaches the server. Hand the browser back
        // to the admin app so its client-side capture can pick it up.
        if (path[2] === "anilist" && !error && !url.searchParams.get("code")) {
          return tokenPageResponse(anilistImplicitReturnPage);
        }

        return jsonEncoded(ErrorBody, { error: "OAuth callback is missing state" }, 400);
      }

      if (error) {
        const cancelled = yield* tryPromise(() => sync.cancelOAuthSession(oauth, state));

        if (cancelled.returnPath) {
          return new Response(null, {
            status: 302,
            headers: {
              location: `${publicSiteOrigin(redirectBase)}${cancelled.returnPath}?oauth=denied&provider=${oauth}`,
              "cache-control": "no-store",
            },
          });
        }

        return jsonEncoded(
          ErrorBody,
          { error: "OAuth authorization was denied", provider: oauth },
          400,
        );
      }

      const code = url.searchParams.get("code");

      if (!code) {
        return jsonEncoded(ErrorBody, { error: "OAuth callback is missing code" }, 400);
      }

      const connection = yield* tryPromise(() => sync.completeOAuthSession(oauth, state, code));

      if (connection.returnPath) {
        return new Response(null, {
          status: 302,
          headers: {
            location: `${publicSiteOrigin(redirectBase)}${connection.returnPath}?oauth=connected&provider=${oauth}`,
            "cache-control": "no-store",
          },
        });
      }

      return jsonEncoded(AuthConnection, connection);
    }

    if (path.length === 3 && request.method === "GET") {
      return jsonEncoded(AuthConnection, yield* tryPromise(() => sync.getAuthConnection(provider)));
    }

    if (path.length === 3 && request.method === "DELETE") {
      yield* tryPromise(() => sync.disconnectAuth(provider));

      return jsonEncoded(AuthDisconnectedResponse, { provider, connected: false as const });
    }

    return jsonEncoded(ErrorBody, { error: "Not found" }, 404);
  });
