import Bookmark02Icon from "@hugeicons/core-free-icons/Bookmark02Icon";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";
import CloudUploadIcon from "@hugeicons/core-free-icons/CloudUploadIcon";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import DashboardSpeed01Icon from "@hugeicons/core-free-icons/DashboardSpeed01Icon";
import Database01Icon from "@hugeicons/core-free-icons/Database01Icon";
import GithubIcon from "@hugeicons/core-free-icons/GithubIcon";
import Key01Icon from "@hugeicons/core-free-icons/Key01Icon";
import LibraryIcon from "@hugeicons/core-free-icons/LibraryIcon";
import Menu01Icon from "@hugeicons/core-free-icons/Menu01Icon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Queue01Icon from "@hugeicons/core-free-icons/Queue01Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import * as Hotkeys from "@jfalava/ui-effect-ui/hotkeys";
import { Sidebar, SidebarLabel } from "@jfalava/ui-effect-ui/sidebar";
import { Toasts } from "@jfalava/ui-effect-ui/toast";
import { Effect, Schema, Stream } from "effect";
import * as Records from "effect/Record";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  ThemeMode,
  applyThemeMode,
  nextThemeMode,
  saveRailCollapsed,
  saveThemeMode,
  systemThemeChanges,
} from "./chrome";
import { icon } from "./icon";
import type { IconData } from "./icon";
import { AdminRoute } from "./routes";

/**
 * The admin's root: it holds the route and the chrome (colour mode, sidebar rail, phone drawer)
 * and draws the page for the route beside the sidebar.
 */

const SOURCE_HREF = "https://github.com/jfalava/manifold";
const SIDEBAR_SHORTCUT = "Mod+B";

type PageTag = keyof typeof AdminRoute.routes;

const pageTitles: Record<PageTag, string> = {
  Overview: "Overview",
  Registry: "Registry",
  MangaDexLibrary: "MangaDex Library",
  Operations: "Sync operations",
  Credentials: "Credentials",
  DurableObjects: "Durable Objects",
  Cache: "Cache",
  Requests: "Requests",
  AniListCallback: "AniList sign-in",
  NotFound: "Page not found",
};

const titleOf = (route: AdminRoute) =>
  AdminRoute.match(
    route,
    Records.map(pageTitles, (title) => () => title),
  );

type NavItem = Readonly<{ tag: PageTag; icon: IconData; href: () => string }>;

// `href` prints under the Router's base, so it is called in the view.
const navGroups: ReadonlyArray<Readonly<{ label: string; items: ReadonlyArray<NavItem> }>> = [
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
      { tag: "DurableObjects", icon: Database01Icon, href: () => AdminRoute.DurableObjects.href() },
      { tag: "Cache", icon: CloudUploadIcon, href: () => AdminRoute.Cache.href() },
      { tag: "Requests", icon: CheckListIcon, href: () => AdminRoute.Requests.href() },
    ],
  },
];

const themeLabels: Record<ThemeMode, string> = { light: "Light", dark: "Dark", system: "System" };
const themeIcons: Record<ThemeMode, IconData> = {
  light: Sun03Icon,
  dark: Moon02Icon,
  system: ComputerIcon,
};

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AdminRoute },
  ToggledRail: {},
  LeftRail: {},
  RequestedOpenDrawer: {},
  RequestedCloseDrawer: {},
  ClickedTheme: {},
  ChangedSystemTheme: {},
});
export type AppMessage = typeof AppMessage.Type;

const AppModel = Schema.Struct({
  route: AdminRoute,
  theme: ThemeMode,
  isRailCollapsed: Schema.Boolean,
  /** The sidebar was just collapsed under the pointer; it opens on hover again once left. */
  isRailSettling: Schema.Boolean,
  isDrawerOpen: Schema.Boolean,
});
type AppModel = typeof AppModel.Type;

// COMMANDS: browser state outside the Model, which none of them report back.

const SaveTheme = Command.make("SaveTheme", { args: { mode: ThemeMode } }, ({ mode }) =>
  Effect.sync(() => {
    saveThemeMode(mode);
    return Component.noop;
  }),
);

const RepaintSystemTheme = Command.make("RepaintSystemTheme", {}, () =>
  Effect.sync(() => {
    applyThemeMode("system");
    return Component.noop;
  }),
);

const SaveRail = Command.make(
  "SaveRail",
  { args: { isCollapsed: Schema.Boolean } },
  ({ isCollapsed }) =>
    Effect.sync(() => {
      saveRailCollapsed(isCollapsed);
      return Component.noop;
    }),
);

// VIEW

const sidebarView = (h: Html.H<AppMessage>, model: AppModel) => {
  const link = (href: string, label: string, data: IconData, isCurrent: boolean) =>
    h.a
      .attrs({ href, "aria-current": isCurrent ? "page" : undefined })
      .children(SidebarLabel(h, data, label));
  const shortcut = Hotkeys.labelOf(SIDEBAR_SHORTCUT);
  const nextTheme = nextThemeMode(model.theme);
  return Sidebar(h, {
    brand: h.a
      .attr("href", AdminRoute.Overview.href())
      .children(
        h.span.class("font-bold tracking-tight text-primary").children("MANIFOLD"),
        h.span.class("text-xs text-muted-foreground").children("/admin"),
      ),
    navLabel: "Administration",
    home: link(
      AdminRoute.Overview.href(),
      pageTitles.Overview,
      DashboardSpeed01Icon,
      AdminRoute.guards.Overview(model.route),
    ),
    groups: navGroups.map((group) => ({
      label: group.label,
      items: group.items.map((item) =>
        link(
          item.href(),
          pageTitles[item.tag],
          item.icon,
          AdminRoute.guards[item.tag](model.route),
        ),
      ),
    })),
    footer: [
      h.a
        .attrs({ href: SOURCE_HREF, target: "_blank", rel: "noopener noreferrer" })
        .children(SidebarLabel(h, GithubIcon, "Source")),
      h.button
        .attrs({
          type: "button",
          title: `Switch to ${themeLabels[nextTheme].toLowerCase()} mode`,
        })
        .on("click", AppMessage.ClickedTheme())
        .children(SidebarLabel(h, themeIcons[model.theme], `Theme: ${themeLabels[model.theme]}`)),
    ],
    isRailCollapsed: model.isRailCollapsed,
    isRailSettling: model.isRailSettling,
    toggleLabel: `${model.isRailCollapsed ? "Expand" : "Collapse"} sidebar (${shortcut})`,
    onToggleRail: AppMessage.ToggledRail(),
    onLeaveRail: AppMessage.LeftRail(),
    drawer: {
      open: model.isDrawerOpen,
      title: "Navigation",
      closeLabel: "Close navigation",
      onOpen: AppMessage.RequestedOpenDrawer(),
      onClose: AppMessage.RequestedCloseDrawer(),
    },
  });
};

/** Until a page is ported, its route says so. */
const pageView = (h: Html.H<AppMessage>, route: AdminRoute) =>
  AdminRoute.guards.NotFound(route)
    ? h.section
        .class("max-w-2xl space-y-3 rounded-xl bg-surface p-card inset-shadow-lit")
        .children(
          h.p.class("text-sm").children("This admin page does not exist."),
          h.a.attr("href", AdminRoute.Overview.href()).class("text-sm").children("Go to Overview"),
        )
    : h.section
        .class("max-w-2xl rounded-xl bg-surface p-card inset-shadow-lit")
        .children(
          h.p
            .class("text-sm text-muted-foreground")
            .children(`${titleOf(route)} is being rebuilt and is not here yet.`),
        );

export const App = Html.component({
  name: "AdminApp",
  props: Schema.Struct({ route: AdminRoute, theme: ThemeMode, isRailCollapsed: Schema.Boolean }),
  model: AppModel,
  message: AppMessage,
}).make({
  init: ($): AppModel => ({
    route: $.props.route,
    theme: $.props.theme,
    isRailCollapsed: $.props.isRailCollapsed,
    isRailSettling: false,
    isDrawerOpen: false,
  }),
  update: {
    // Picking a page in the phone drawer puts the drawer away.
    ChangedRoute: ($, { route }) => $.evolve({ route, isDrawerOpen: false }),
    ToggledRail: ($) => {
      const isCollapsed = !$.model.isRailCollapsed;
      return $.evolve({ isRailCollapsed: isCollapsed, isRailSettling: isCollapsed }).run(
        SaveRail.make({ isCollapsed }),
      );
    },
    LeftRail: ($) => $.evolve({ isRailSettling: false }),
    RequestedOpenDrawer: ($) => $.evolve({ isDrawerOpen: true }),
    RequestedCloseDrawer: ($) => $.evolve({ isDrawerOpen: false }),
    ClickedTheme: ($) => {
      const mode = nextThemeMode($.model.theme);
      return $.evolve({ theme: mode }).run(SaveTheme.make({ mode }));
    },
    ChangedSystemTheme: ($) =>
      $.model.theme === "system" ? $.run(RepaintSystemTheme.make({})) : $.model,
  },
  subscriptions: ({ model }) => [
    Router.subscription(AdminRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    model.theme === "system" &&
      Subscription.make("system-theme", model.theme, () =>
        systemThemeChanges.pipe(Stream.map(() => AppMessage.ChangedSystemTheme())),
      ),
    Subscription.make(
      "shortcuts",
      Hotkeys.stream<AppMessage>({
        bindings: [{ keys: SIDEBAR_SHORTCUT, mapEvent: () => AppMessage.ToggledRail() }],
      }),
    ),
  ],
  head: ({ model }) => [Head.title(`${titleOf(model.route)} | MANIFOLD/admin`)],
  view: (h, model) =>
    Toasts(h, {
      label: "Notifications",
      closeLabel: "Close",
      children: h.div.class("min-h-dvh md:grid md:grid-cols-[auto_minmax(0,1fr)]").children(
        sidebarView(h, model),
        h.div.class("min-w-0").children(
          h.header.class("sticky top-0 z-20 border-b bg-background").children(
            h.div
              .class(
                "mx-auto flex min-h-14 w-full max-w-screen-2xl items-center gap-control-gap px-4 sm:px-6 lg:px-8",
              )
              .children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-label": "Open navigation",
                    "aria-haspopup": "dialog",
                  })
                  .on("click", AppMessage.RequestedOpenDrawer())
                  .class(
                    "-ml-2 grid size-control-lg place-items-center rounded-md text-muted-foreground hover:bg-raised hover:text-foreground md:hidden",
                  )
                  .children(icon(h, Menu01Icon, "size-5")),
                h.h1
                  .class("truncate text-sm font-semibold tracking-tight")
                  .children(titleOf(model.route)),
              ),
          ),
          h.main
            .attr("id", "content")
            .class("mx-auto w-full max-w-screen-2xl px-4 py-6 sm:px-6 lg:px-8")
            .children(pageView(h, model.route)),
        ),
      ),
    }),
});
