import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { AuthConnection, AuthProvider } from "@manifold/contract";
import { Clock, Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import { anilistImplicitAuthorizeUrl, beginAniListAuthorize } from "../lib/anilist-authorize";
import { pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import {
  buttonClass,
  primaryButtonClass,
  smallButtonClass,
  smallCardDangerButtonClass,
  toast,
  when,
} from "./parts";

/**
 * Credentials: whether the Worker holds a token for AniList, MAL and MangaDex, and how to get
 * one. MangaDex connects from the deployment's secrets, MAL through its sign-in page, which comes
 * back here, and AniList in this tab through the callback page, or by pasting a token, since
 * AniList refuses the Worker.
 */

const title = pageTitles.Credentials;

const PROVIDERS = ["anilist", "mal", "mangadex"] as const;

const names: Record<AuthProvider, string> = {
  anilist: "AniList",
  mal: "MyAnimeList",
  mangadex: "MangaDex",
};

const hints: Record<AuthProvider, string> = {
  anilist: "Signs in through AniList in this tab, or takes a pasted token.",
  mal: "Signs in through MyAnimeList, which sends you back here.",
  mangadex: "Signs in with the account in the deployment's secrets.",
};

// SCHEMAS

const Action = Schema.Literals(["connect", "disconnect"]);

export const CredentialsModel = Schema.Struct({
  connections: Schema.NullOr(Schema.Array(AuthConnection)),
  isLoading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The provider with a request in flight, and what it is. */
  acting: Schema.NullOr(Schema.Struct({ provider: AuthProvider, action: Action })),
  /** The AniList token being pasted, or null while the field is closed. */
  typed: Schema.NullOr(Schema.String),
});
export type CredentialsModel = typeof CredentialsModel.Type;

export const CredentialsMessage = UiSchema.TaggedEnum({
  GotConnections: { connections: Schema.Array(AuthConnection) },
  FailedLoad: { error: Schema.String },
  ClickedReload: {},
  ClickedConnect: { provider: AuthProvider },
  GotMalUrl: { url: Schema.String },
  ClickedPasteToken: {},
  TypedToken: { value: Schema.String },
  ClickedCancelPaste: {},
  ClickedSaveToken: {},
  ClickedDisconnect: { provider: AuthProvider },
  Updated: { connection: AuthConnection, done: Schema.String, isSuccess: Schema.Boolean },
  FailedAction: { heading: Schema.String, error: Schema.String },
  ReturnedFromSignIn: {},
  ClickedOpenNavigation: {},
});
export type CredentialsMessage = typeof CredentialsMessage.Type;
const Message = CredentialsMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const CredentialsEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// COMMANDS

const failed = (heading: string) =>
  Effect.catch((error: unknown) =>
    Effect.succeed(Message.FailedAction({ heading, error: errorText(error) })),
  );

class LoadConnections extends Command.Service<LoadConnections>()(
  "admin/credentials/LoadConnections",
  { success: CredentialsMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.auth.list().pipe(
          Effect.map((connections) => Message.GotConnections({ connections })),
          Effect.catch((error) => Effect.succeed(Message.FailedLoad({ error: errorText(error) }))),
        );
    }),
  );
}

class ConnectMangaDex extends Command.Service<ConnectMangaDex>()(
  "admin/credentials/ConnectMangaDex",
  { success: CredentialsMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.auth.loginMangaDex().pipe(
          Effect.map((connection) =>
            Message.Updated({
              connection,
              done: connection.connected
                ? "MangaDex connected"
                : "MangaDex answered, but is not connected",
              isSuccess: connection.connected,
            }),
          ),
          failed("Could not connect MangaDex"),
        );
    }),
  );
}

class StartMal extends Command.Service<StartMal>()("admin/credentials/StartMal", {
  success: CredentialsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.auth.startMal().pipe(
          Effect.map(({ authorizationUrl }) => Message.GotMalUrl({ url: authorizationUrl })),
          failed("Could not start the MyAnimeList sign-in"),
        );
    }),
  );
}

class ImportToken extends Command.Service<ImportToken>()("admin/credentials/ImportToken", {
  args: { accessToken: Schema.String },
  success: CredentialsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ accessToken }) =>
        client.auth.importAniList({ payload: { accessToken } }).pipe(
          Effect.map((connection) =>
            Message.Updated({ connection, done: "AniList token saved", isSuccess: true }),
          ),
          failed("Could not save the AniList token"),
        );
    }),
  );
}

class Disconnect extends Command.Service<Disconnect>()("admin/credentials/Disconnect", {
  args: { provider: AuthProvider },
  success: CredentialsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ provider }) =>
        client.auth.disconnect({ payload: { provider } }).pipe(
          Effect.map((connection) =>
            Message.Updated({
              connection,
              done: `${names[provider]} disconnected`,
              isSuccess: true,
            }),
          ),
          failed(`Could not disconnect ${names[provider]}`),
        );
    }),
  );
}

/**
 * Marks this tab, then leaves for AniList, in that order: the callback imports a token only in
 * the tab that carries a fresh mark.
 */
const AuthorizeAniList = Command.make("AuthorizeAniList", {}, () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    beginAniListAuthorize(window.sessionStorage, now);
    window.location.assign(anilistImplicitAuthorizeUrl());
    return Component.noop;
  }),
);

/** Hands `init` a message, since only `update` can show a toast. */
const ShowReturn = Command.make("ShowSignInReturn", {}, () =>
  Effect.succeed(Message.ReturnedFromSignIn()),
);

// VIEW

type H = Html.H<CredentialsMessage>;
type Model = CredentialsModel;

const connectionOf = (model: Model, provider: AuthProvider) =>
  model.connections?.find((row) => row.provider === provider);

const isActing = (model: Model, provider: AuthProvider, action: typeof Action.Type) =>
  model.acting?.provider === provider && model.acting.action === action;

const connectLabel = (provider: AuthProvider, isConnected: boolean) => {
  if (provider === "anilist") {
    return isConnected ? "Authorize again" : "Authorize";
  }
  return isConnected ? "Reconnect" : "Connect";
};

const pasteView = (h: H, model: Model, typed: string) => {
  const isSaving = isActing(model, "anilist", "connect");
  return h.div.class("flex flex-wrap items-center gap-2").children(
    h.input
      .attrs({
        type: "password",
        placeholder: "AniList access token",
        "aria-label": "AniList access token",
        autocomplete: "off",
      })
      .value(typed)
      .disabled(isSaving)
      .class(
        "h-control-sm min-w-48 flex-1 rounded-md border-0 bg-(image:--jfa-field-fill) px-2 [font-family:inherit] text-[0.8125rem] inset-ring inset-ring-input placeholder:text-muted-foreground focus:inset-ring-2 focus:inset-ring-ring focus:outline-none max-sm:basis-full",
      )
      .on("input", ({ value }) => Message.TypedToken({ value }))
      .on("keydown", ({ key }) => (key === "Enter" ? Message.ClickedSaveToken() : undefined)),
    h.button
      .attr("type", "button")
      .disabled(isSaving || typed.trim() === "")
      .on("click", Message.ClickedSaveToken())
      .class(smallButtonClass)
      .children(isSaving ? "Saving…" : "Save token"),
    h.button
      .attr("type", "button")
      .disabled(isSaving)
      .on("click", Message.ClickedCancelPaste())
      .class(smallButtonClass)
      .children("Cancel"),
  );
};

const providerView = (h: H, model: Model, provider: AuthProvider) => {
  const connection = connectionOf(model, provider);
  const isConnected = connection?.connected === true;
  const isBusy = model.acting !== null;
  const dates = [
    connection?.expiresAt === undefined ? undefined : `expires ${when(connection.expiresAt)}`,
    connection?.updatedAt === undefined ? undefined : `updated ${when(connection.updatedAt)}`,
  ].filter((part) => part !== undefined);
  return h.li.class("grid gap-2 border-t pt-card first:border-t-0 first:pt-0").children(
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
      h.div.class("grid min-w-56 flex-1 gap-0.5").children(
        h.span.class("flex flex-wrap items-center gap-2").children(
          h.strong.class("font-semibold").children(names[provider]),
          h.span
            .attr("data-tone", isConnected ? "green" : "orange")
            .class("ui-pill")
            .children(isConnected ? "Connected" : "Not connected"),
        ),
        h.span
          .class("text-xs text-muted-foreground")
          .children(
            dates.length === 0 ? hints[provider] : `${hints[provider]} Token ${dates.join(", ")}.`,
          ),
      ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.button
          .attr("type", "button")
          .disabled(isBusy)
          .on("click", Message.ClickedConnect({ provider }))
          .class(isConnected ? smallButtonClass : primaryButtonClass)
          .children(
            isActing(model, provider, "connect") && model.typed === null
              ? "Connecting…"
              : connectLabel(provider, isConnected),
          ),
        provider === "anilist" &&
          model.typed === null &&
          h.button
            .attr("type", "button")
            .disabled(isBusy)
            .on("click", Message.ClickedPasteToken())
            .class(smallButtonClass)
            .children("Paste token"),
        isConnected &&
          h.button
            .attr("type", "button")
            .disabled(isBusy)
            .on("click", Message.ClickedDisconnect({ provider }))
            .class(smallCardDangerButtonClass)
            .children(isActing(model, provider, "disconnect") ? "Disconnecting…" : "Disconnect"),
      ),
    ),
    provider === "anilist" && model.typed !== null && pasteView(h, model, model.typed),
  );
};

const errorView = (h: H, error: string) =>
  h.div
    .attr("role", "alert")
    .class(
      "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-destructive/10 px-3 py-2.5 text-[0.8125rem]",
    )
    .children(
      icon(h, Alert02Icon, "size-5 shrink-0 text-destructive"),
      h.strong.class("font-semibold text-destructive").children("Loading the connections failed"),
      h.span.class("min-w-0").children(error),
    );

const contentView = (h: H, model: Model) =>
  h.div.class("grid max-w-4xl gap-card").children(
    model.error !== null && errorView(h, model.error),
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
      h.p
        .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
        .children(
          "Tokens the Worker keeps, encrypted, to sync your lists. The browser never sees them.",
        ),
      h.button
        .attr("type", "button")
        .disabled(model.isLoading)
        .on("click", Message.ClickedReload())
        .class(buttonClass)
        .children(
          icon(h, Refresh01Icon, model.isLoading ? "size-4 animate-spin" : "size-4"),
          model.isLoading ? "Reloading…" : "Reload",
        ),
    ),
    model.connections !== null &&
      h.ul
        .class("m-0 grid list-none gap-card rounded-xl border bg-surface p-card text-[0.8125rem]")
        .children(...PROVIDERS.map((provider) => providerView(h, model, provider))),
  );

// COMPONENT

const returnToast = (
  oauth: "connected" | "denied" | undefined,
  provider: AuthProvider | undefined,
) => {
  if (oauth === undefined || provider === undefined) {
    return undefined;
  }
  return oauth === "connected"
    ? toast(`credentials-${provider}`, "success", `${names[provider]} connected`)
    : toast(`credentials-${provider}`, "error", `${names[provider]} sign-in was denied`);
};

export const CredentialsPage = Html.component({
  name: "CredentialsPage",
  props: Schema.Struct({
    oauth: Schema.optional(Schema.Literals(["connected", "denied"])),
    provider: Schema.optional(AuthProvider),
  }),
  model: CredentialsModel,
  message: CredentialsMessage,
  events: CredentialsEvents,
  restore: false,
})
  .make({
    init: ($) => {
      const started = $.set({
        connections: null,
        isLoading: true,
        error: null,
        acting: null,
        typed: null,
      }).run(LoadConnections.make({}));
      return $.props.oauth === undefined ? started : started.run(ShowReturn.make({}));
    },
    update: {
      GotConnections: ($, { connections }) =>
        $.evolve({ connections, isLoading: false, error: null }),
      FailedLoad: ($, { error }) => $.evolve({ isLoading: false, error }),
      ClickedReload: ($) =>
        $.model.isLoading ? $.model : $.evolve({ isLoading: true }).run(LoadConnections.make({})),
      ClickedConnect: ($, { provider }) => {
        if ($.model.acting !== null) {
          return $.model;
        }
        const commands = {
          anilist: AuthorizeAniList.make({}),
          mal: StartMal.make({}),
          mangadex: ConnectMangaDex.make({}),
        };
        return $.evolve({ acting: { provider, action: "connect" } }).run(commands[provider]);
      },
      // The page stays busy while the browser leaves for MyAnimeList.
      GotMalUrl: ($, { url }) =>
        $.evolve({}).run(Router.Load.make({ href: url }).pipe(Command.asNoop)),
      ClickedPasteToken: ($) => $.evolve({ typed: "" }),
      TypedToken: ($, { value }) => $.evolve({ typed: value }),
      ClickedCancelPaste: ($) => $.evolve({ typed: null }),
      ClickedSaveToken: ($) => {
        const accessToken = $.model.typed?.trim() ?? "";
        return accessToken === "" || $.model.acting !== null
          ? $.model
          : $.evolve({ acting: { provider: "anilist", action: "connect" } }).run(
              ImportToken.make({ accessToken }),
            );
      },
      ClickedDisconnect: ($, { provider }) =>
        $.model.acting === null
          ? $.evolve({ acting: { provider, action: "disconnect" } }).run(
              Disconnect.make({ provider }),
            )
          : $.model,
      Updated: ($, { connection, done, isSuccess }) =>
        $.evolve({
          connections: PROVIDERS.flatMap((provider) => {
            const row =
              provider === connection.provider ? connection : connectionOf($.model, provider);
            return row === undefined ? [] : [row];
          }),
          acting: null,
          typed: connection.provider === "anilist" ? null : $.model.typed,
        }).send(
          ToastProvider,
          toast(`credentials-${connection.provider}`, isSuccess ? "success" : "error", done),
        ),
      FailedAction: ($, { heading, error }) =>
        $.evolve({ acting: null }).send(
          ToastProvider,
          toast(`credentials-action`, "error", heading, error),
        ),
      // A sign-in's return shows once: the address drops it, so a reload doesn't repeat it.
      ReturnedFromSignIn: ($) => {
        const notice = returnToast($.props.oauth, $.props.provider);
        const cleared = $.evolve({}).run(
          Router.replace(AdminRoute, AdminRoute.Credentials()).pipe(Command.asNoop),
        );
        return notice === undefined ? cleared : cleared.send(ToastProvider, notice);
      },
      ClickedOpenNavigation: ($) => $.emit(CredentialsEvents.RequestedNavigation()),
    },
    view: (h, model) =>
      frame(h, {
        title,
        onOpenNavigation: Message.ClickedOpenNavigation(),
        content: contentView(h, model),
      }),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        LoadConnections.layer,
        ConnectMangaDex.layer,
        StartMal.layer,
        ImportToken.layer,
        Disconnect.layer,
      ).pipe(Layer.provideMerge(AdminClient.layer)),
    ),
  );
