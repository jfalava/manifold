import "./styles.css";
import "@jfalava/ui-brand/signature.css";
import "@jfalava/ui-brand/signature";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import { App } from "./App";
import { readRailCollapsed, readThemeMode } from "./chrome";
import { AdminRoute, base } from "./routes";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no #root element to mount the admin into");
}

// index.html already painted the colour mode; the root keeps it and the rail from here.
const chrome = { theme: readThemeMode(), isRailCollapsed: readRailCollapsed() };

Layer.suspend(() =>
  BrowserHost.mount(
    App,
    Router.props(AdminRoute).pipe(Effect.map(({ route }) => ({ route, ...chrome }))),
    root,
  ),
).pipe(
  Layer.provide(BrowserRouter.layer({ routes: AdminRoute, base })),
  Layer.launch,
  Effect.runFork,
);
