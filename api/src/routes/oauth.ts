import { Effect, Result } from "effect";

import { errorMessage } from "@manifold/json";
import { hostLogError } from "../effect-host";
import { json, tryPromise } from "../http";
import type { RouteContext, RouteEffect } from "../http";
import { DEVICE_CODE_GRANT_TYPE, isDeviceGithubState } from "../manifold-sync/device-grant";
import { clearBindingCookie, deviceApprovalResultPage, readBindingCookie } from "./device";

const oauthError = (error: string, description: string, status = 400): Response =>
  json({ error, error_description: description }, status);

// These routes answer callers without a bearer, so the cause (secret binding
// names, upstream bodies) goes to the log and the response stays generic.
const oauthFailure = (
  error: string,
  description: string,
  cause: string,
  status = 400,
): Response => {
  hostLogError(`[manifold/api] oauth ${error}:${cause}`);

  return oauthError(error, description, status);
};

const redirect = (location: string): Response =>
  new Response(null, {
    status: 302,
    headers: { location, "cache-control": "no-store" },
  });

const githubAccountMismatchPage = (): Response =>
  new Response(
    `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>GitHub account not authorized</title></head>
<body>
<main>
<h1>GitHub account not authorized</h1>
<p>GitHub login succeeded, but this account is not authorized to use this Manifold instance.</p>
<p>Switch to the configured GitHub account in your browser, then return to Paperback and try again.</p>
</main>
</body>
</html>`,
    {
      status: 403,
      headers: {
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "content-type": "text/html; charset=utf-8",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    },
  );

export const handleOAuth = (ctx: RouteContext): RouteEffect =>
  Effect.gen(function* () {
    const { path, request, env, url } = ctx;
    const sync = env.MANIFOLD_SYNC.getByName("default");

    if (
      path[0] === "v1" &&
      path[1] === "oauth" &&
      path.length === 3 &&
      path[2] === "authorize" &&
      request.method === "GET"
    ) {
      const start = yield* Effect.result(
        tryPromise(() =>
          sync.createManifoldOAuthAuthorization({
            clientId: url.searchParams.get("client_id") ?? "",
            redirectUri: url.searchParams.get("redirect_uri") ?? "",
            responseType: url.searchParams.get("response_type") ?? "",
            state: url.searchParams.get("state") ?? "",
            codeChallenge: url.searchParams.get("code_challenge") ?? "",
            codeChallengeMethod: url.searchParams.get("code_challenge_method") ?? "",
          }),
        ),
      );

      if (Result.isFailure(start)) {
        return oauthFailure(
          "invalid_request",
          "Authorization request was rejected",
          start.failure.cause.message,
        );
      }

      return redirect(start.success.authorizationUrl);
    }

    if (
      path[0] === "v1" &&
      path[1] === "oauth" &&
      path[2] === "github" &&
      path.length === 4 &&
      path[3] === "callback" &&
      request.method === "GET"
    ) {
      const state = url.searchParams.get("state");

      if (!state) {
        return oauthError("invalid_request", "OAuth callback is missing state");
      }

      if (isDeviceGithubState(state)) {
        const result = yield* tryPromise(() =>
          sync.completeDeviceGithub(
            state,
            readBindingCookie(request),
            url.searchParams.get("code") ?? undefined,
            url.searchParams.get("error") ?? undefined,
          ),
        );

        return clearBindingCookie(deviceApprovalResultPage(result));
      }

      const complete = yield* Effect.result(
        tryPromise(() =>
          sync.completeGithubOAuth(
            state,
            url.searchParams.get("code") ?? undefined,
            url.searchParams.get("error") ?? undefined,
          ),
        ),
      );

      if (Result.isFailure(complete)) {
        return oauthFailure(
          "invalid_grant",
          "Sign-in could not be completed",
          complete.failure.cause.message,
        );
      }

      if (complete.success.accountMismatch) {
        return githubAccountMismatchPage();
      }

      return redirect(complete.success.redirectUri);
    }

    if (
      path[0] === "v1" &&
      path[1] === "oauth" &&
      path.length === 3 &&
      path[2] === "token" &&
      request.method === "POST"
    ) {
      const body = yield* tryPromise(() => request.text());
      const form = new URLSearchParams(body);

      if (form.get("grant_type") === DEVICE_CODE_GRANT_TYPE) {
        const poll = yield* tryPromise(() =>
          sync.pollDeviceToken(form.get("client_id") ?? "", form.get("device_code") ?? ""),
        );

        if (poll.kind === "token") {
          return json(poll.token);
        }

        return json({ error: poll.error }, poll.error === "invalid_client" ? 401 : 400);
      }

      const token = yield* Effect.result(
        tryPromise(() =>
          sync.exchangeManifoldOAuthToken({
            grantType: form.get("grant_type") ?? "",
            clientId: form.get("client_id") ?? undefined,
            redirectUri: form.get("redirect_uri") ?? undefined,
            code: form.get("code") ?? undefined,
            codeVerifier: form.get("code_verifier") ?? undefined,
            refreshToken: form.get("refresh_token") ?? undefined,
          }),
        ),
      );

      if (Result.isFailure(token)) {
        return oauthFailure(
          "invalid_grant",
          "Token request was rejected",
          token.failure.cause.message,
        );
      }

      return json(token.success);
    }

    return null;
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        oauthFailure("server_error", "Internal server error", errorMessage(error), 500),
      ),
    ),
  );
