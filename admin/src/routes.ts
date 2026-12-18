import { AuthProvider } from "@manifold/contract";
import { Schema } from "effect";
import { Route } from "effect/ui";

/** The admin's pages, under `base`. Each page adds its search params when it is ported. */

export const base = "/admin";

export const AdminRoute = Route.union({
  Overview: Route.make("/"),
  Registry: Route.make("/registry"),
  RegistryEntry: Route.make("/registry/:id", { params: { id: Schema.String } }),
  MangaDexLibrary: Route.make("/mangadex-library"),
  Reading: Route.make("/reading"),
  Operations: Route.make("/operations"),
  // MAL's sign-in returns here with `?oauth=connected|denied&provider=mal`, and the AniList
  // callback with `?oauth=connected&provider=anilist`; the page shows it once and drops it.
  Credentials: Route.make("/credentials", {
    search: {
      oauth: Schema.optional(Schema.Literals(["connected", "denied"])),
      provider: Schema.optional(AuthProvider),
    },
  }),
  // AniList's registered redirect for the admin app (lib/registry.ts); it imports the token.
  AniListCallback: Route.make("/api/anilist/callback"),
  NotFound: Route.make("/*"),
});
export type AdminRoute = typeof AdminRoute.Type;
