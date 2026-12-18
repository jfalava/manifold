import Bookmark02Icon from "@hugeicons/core-free-icons/Bookmark02Icon";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";
import CloudUploadIcon from "@hugeicons/core-free-icons/CloudUploadIcon";
import Database01Icon from "@hugeicons/core-free-icons/Database01Icon";
import Key01Icon from "@hugeicons/core-free-icons/Key01Icon";
import LibraryIcon from "@hugeicons/core-free-icons/LibraryIcon";
import Queue01Icon from "@hugeicons/core-free-icons/Queue01Icon";
import type { Result } from "@jfalava/ui-effect-ui/omnibar";
import { Effect, Option, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";

import type { IconData } from "./icon";
import { AdminRoute, base } from "./routes";

/** The admin's pages: their titles, and the sidebar's groups. */

export type PageTag = keyof typeof AdminRoute.routes;

export const pageTitles: Record<PageTag, string> = {
  Overview: "Overview",
  Registry: "Registry",
  RegistryEntry: "Registry entry",
  MangaDexLibrary: "MangaDex Library",
  Operations: "Sync operations",
  Credentials: "Credentials",
  DurableObjects: "Durable Objects",
  Cache: "Cache",
  Requests: "Requests",
  AniListCallback: "AniList sign-in",
  NotFound: "Page not found",
};

export type NavItem = Readonly<{ tag: PageTag; icon: IconData; href: () => string }>;

// `href` prints under the Router's base, so it is called in a view.
export const navGroups: ReadonlyArray<Readonly<{ label: string; items: ReadonlyArray<NavItem> }>> =
  [
    {
      label: "Library",
      items: [
        { tag: "Registry", icon: LibraryIcon, href: () => AdminRoute.Registry.href() },
        {
          tag: "MangaDexLibrary",
          icon: Bookmark02Icon,
          href: () => AdminRoute.MangaDexLibrary.href(),
        },
      ],
    },
    {
      label: "Operations",
      items: [
        { tag: "Operations", icon: Queue01Icon, href: () => AdminRoute.Operations.href() },
        { tag: "Credentials", icon: Key01Icon, href: () => AdminRoute.Credentials.href() },
      ],
    },
    {
      label: "Infrastructure",
      items: [
        {
          tag: "DurableObjects",
          icon: Database01Icon,
          href: () => AdminRoute.DurableObjects.href(),
        },
        { tag: "Cache", icon: CloudUploadIcon, href: () => AdminRoute.Cache.href() },
        { tag: "Requests", icon: CheckListIcon, href: () => AdminRoute.Requests.href() },
      ],
    },
  ];

const OpenTab = Command.make("OpenTab", { args: { href: Schema.String } }, ({ href }) =>
  Effect.sync(() => {
    window.open(href, "_blank", "noopener");
    return Component.noop;
  }),
);

/**
 * Goes to an href an Omnibar picked: in the app for the admin's own paths, which the routes
 * parse without the base; with a full load otherwise; in a new tab when asked.
 */
export const navigate = (href: string, isNewTab: boolean) => {
  if (isNewTab) {
    return OpenTab.make({ href });
  }
  const isOwn = href === base || href.startsWith(`${base}/`);
  return Option.match(isOwn ? AdminRoute.parse(href.slice(base.length) || "/") : Option.none(), {
    onNone: () => Router.Load.make({ href }).pipe(Command.asNoop),
    onSome: (route) => Router.push(AdminRoute, route).pipe(Command.asNoop),
  });
};

/** Every page, as an Omnibar searches them once its page scope is dropped. Call it in a view. */
export const pageIndex = (): ReadonlyArray<Result> => [
  {
    key: "Overview",
    kind: "page",
    title: pageTitles.Overview,
    meta: "Dashboard",
    href: AdminRoute.Overview.href(),
    thumb: null,
    pills: [],
  },
  ...navGroups.flatMap((group) =>
    group.items.map((item): Result => ({
      key: item.tag,
      kind: "page",
      title: pageTitles[item.tag],
      meta: group.label,
      href: item.href(),
      thumb: null,
      pills: [],
    })),
  ),
];
