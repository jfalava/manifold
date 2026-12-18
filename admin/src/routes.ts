import { Schema } from "effect";
import { Route } from "effect/ui";

/** The admin's pages, under `base`. Each page adds its search params when it is ported. */

export const base = "/admin";

export const AdminRoute = Route.union({
  Overview: Route.make("/"),
  Registry: Route.make("/registry"),
  RegistryEntry: Route.make("/registry/:id", { params: { id: Schema.String } }),
  MangaDexLibrary: Route.make("/mangadex-library"),
  Operations: Route.make("/operations"),
  Credentials: Route.make("/credentials"),
  DurableObjects: Route.make("/durable-objects"),
  Cache: Route.make("/cache"),
  Requests: Route.make("/requests"),
  // AniList's registered redirect for the admin app (lib/registry.ts); it imports the token.
  AniListCallback: Route.make("/api/anilist/callback"),
  NotFound: Route.make("/*"),
});
export type AdminRoute = typeof AdminRoute.Type;
