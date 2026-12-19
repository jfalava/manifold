import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import DashboardSpeed01Icon from "@hugeicons/core-free-icons/DashboardSpeed01Icon";
import GithubIcon from "@hugeicons/core-free-icons/GithubIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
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
import { frame } from "./frame";
import type { IconData } from "./icon";
import { navGroups, pageTitles } from "./navigation";
import { AniListCallbackPage } from "./pages/AniListCallbackPage";
import { CredentialsPage } from "./pages/CredentialsPage";
import { MangaDexLibraryPage } from "./pages/MangaDexLibraryPage";
import { OperationsPage } from "./pages/OperationsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ReadingPage } from "./pages/ReadingPage";
import { RegistryEntryPage } from "./pages/RegistryEntryPage";
import { RegistryPage } from "./pages/RegistryPage";
import { AdminRoute } from "./routes";

/**
 * The admin's root: it holds the route and the chrome (colour mode, sidebar rail, phone drawer)
 * and draws the page for the route beside the sidebar.
 */

const SOURCE_HREF = "https://github.com/jfalava/manifold";
const SIDEBAR_SHORTCUT = "Mod+B";

const titleOf = (route: AdminRoute) =>
  AdminRoute.match(
    route,
    Records.map(pageTitles, (title) => () => title),
  );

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
      .attr("aria-label", "Manifold by JFA")
      // The byline after the name, as jfa.dev's headers draw it.
      .children(
        h.span
          .class("font-bold tracking-tight text-primary")
          .children(
            h.span.class("uppercase").children("Manifold"),
            h.span.class("pl-0.5 text-xs tracking-tight").children("by JFA"),
          ),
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

/** A path the routes don't know. */
const notFoundView = (h: Html.H<AppMessage>) =>
  h.section
    .class("max-w-2xl space-y-3 rounded-xl bg-surface p-card inset-shadow-lit")
    .children(
      h.p.class("text-sm").children("This admin page does not exist."),
      h.a.attr("href", AdminRoute.Overview.href()).class("text-sm").children("Go to Overview"),
    );

const onEmit = { RequestedNavigation: () => AppMessage.RequestedOpenDrawer() };

/** The page for the route, or the not-found card in the frame. */
const routeView = (h: Html.H<AppMessage>, route: AdminRoute) => {
  if (AdminRoute.guards.Overview(route)) {
    return OverviewPage(h, { key: "overview", props: {}, onEmit });
  }
  if (AdminRoute.guards.Credentials(route)) {
    const { oauth, provider } = route.search;
    return CredentialsPage(h, {
      key: "credentials",
      props: {
        ...(oauth !== undefined && { oauth }),
        ...(provider !== undefined && { provider }),
      },
      onEmit,
    });
  }
  if (AdminRoute.guards.AniListCallback(route)) {
    return AniListCallbackPage(h, { key: "anilist-callback", props: {}, onEmit });
  }
  if (AdminRoute.guards.MangaDexLibrary(route)) {
    return MangaDexLibraryPage(h, { key: "mangadex-library", props: {}, onEmit });
  }
  if (AdminRoute.guards.Reading(route)) {
    return ReadingPage(h, { key: "reading", props: {}, onEmit });
  }
  if (AdminRoute.guards.Operations(route)) {
    return OperationsPage(h, { key: "operations", props: {}, onEmit });
  }
  if (AdminRoute.guards.Registry(route)) {
    return RegistryPage(h, { key: "registry", props: {}, onEmit });
  }
  if (AdminRoute.guards.RegistryEntry(route)) {
    const { id } = route.params;
    return RegistryEntryPage(h, { key: `registry-entry-${id}`, props: { id }, onEmit });
  }
  return frame(h, {
    title: titleOf(route),
    onOpenNavigation: AppMessage.RequestedOpenDrawer(),
    content: notFoundView(h),
  });
};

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
      children: h.div
        .class("min-h-dvh md:grid md:grid-cols-[auto_minmax(0,1fr)]")
        .children(sidebarView(h, model), routeView(h, model.route)),
    }),
});
