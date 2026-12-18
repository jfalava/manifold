import { Context, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { AdminApi } from "./api";

const makeClient = HttpApiClient.make(AdminApi, {
  transformClient: (client) =>
    client.pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("x-requested-with", "XMLHttpRequest")),
    ),
});

/**
 * The admin API's client, for the Command services and Subscriptions of a page that provides
 * `AdminClient.layer`. `X-Requested-With` makes Cloudflare Access answer an expired session with
 * a 401 instead of a redirect to its login page, which fetch could not follow.
 */
export class AdminClient extends Context.Service<
  AdminClient,
  HttpApiClient.ForApi<typeof AdminApi>
>()("@manifold/admin/client/AdminClient") {
  static readonly layer = Layer.effect(AdminClient, makeClient).pipe(
    Layer.provide(FetchHttpClient.layer),
  );
}

/** The API's message for its declared failure, or a hint for transport and decode failures. */
export const errorText = (cause: unknown): string =>
  typeof cause === "object" && cause !== null && "error" in cause && typeof cause.error === "string"
    ? cause.error
    : "Request failed. Check your connection and Access session, then retry.";
