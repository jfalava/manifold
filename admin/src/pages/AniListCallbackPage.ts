import { Clock, Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { readAniListCallback } from "../lib/anilist-authorize";
import { pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import { primaryButtonClass } from "./parts";

/**
 * Where AniList sends the browser after Authorize, with the token in the URL fragment, which
 * never reaches the Worker. The page reads it once, drops it from the address so a reload or
 * the history cannot import it again, imports it, and returns to Credentials.
 */

const title = pageTitles.AniListCallback;

// SCHEMAS

export const AniListCallbackModel = Schema.Struct({
  state: Schema.Literals(["working", "failed"]),
  message: Schema.String,
});
export type AniListCallbackModel = typeof AniListCallbackModel.Type;

export const AniListCallbackMessage = UiSchema.TaggedEnum({
  Imported: {},
  Failed: { message: Schema.String },
  ClickedOpenNavigation: {},
});
export type AniListCallbackMessage = typeof AniListCallbackMessage.Type;
const Message = AniListCallbackMessage;

export const AniListCallbackEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// COMMANDS

class ImportFromHash extends Command.Service<ImportFromHash>()(
  "admin/anilist-callback/ImportFromHash",
  { success: AniListCallbackMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const { hash, pathname, search } = window.location;
          const callback = readAniListCallback(hash, window.sessionStorage, now);
          // Drop the fragment before anything else, so a refresh cannot import the bearer again.
          window.history.replaceState(window.history.state, "", `${pathname}${search}`);
          if (callback.kind === "refused") {
            return Message.Failed({ message: callback.message });
          }
          const { accessToken, expiresIn } = callback;
          return yield* client.auth
            .importAniList({
              payload: expiresIn === undefined ? { accessToken } : { accessToken, expiresIn },
            })
            .pipe(
              Effect.as(Message.Imported()),
              Effect.catch((error) =>
                Effect.succeed(Message.Failed({ message: errorText(error) })),
              ),
            );
        });
    }),
  );
}

// COMPONENT

export const AniListCallbackPage = Html.component({
  name: "AniListCallbackPage",
  props: Schema.Struct({}),
  model: AniListCallbackModel,
  message: AniListCallbackMessage,
  events: AniListCallbackEvents,
  restore: false,
})
  .make({
    init: ($) =>
      $.set({ state: "working", message: "Importing the AniList token…" }).run(
        ImportFromHash.make({}),
      ),
    update: {
      Imported: ($) =>
        $.evolve({ message: "AniList connected. Returning to Credentials…" }).run(
          Router.replace(
            AdminRoute,
            AdminRoute.Credentials({ search: { oauth: "connected", provider: "anilist" } }),
          ).pipe(Command.asNoop),
        ),
      Failed: ($, { message }) => $.evolve({ state: "failed", message }),
      ClickedOpenNavigation: ($) => $.emit(AniListCallbackEvents.RequestedNavigation()),
    },
    view: (h, model) =>
      frame(h, {
        title,
        onOpenNavigation: Message.ClickedOpenNavigation(),
        content: h.section
          .attr("role", model.state === "failed" ? "alert" : "status")
          .class("grid max-w-2xl gap-card rounded-xl bg-surface p-card text-sm inset-shadow-lit")
          .children(
            model.state === "failed" &&
              h.strong.class("font-semibold text-destructive").children("AniList is not connected"),
            h.p.class("m-0 break-words").children(model.message),
            model.state === "failed" &&
              h.a
                .attr("href", AdminRoute.Credentials.href())
                .class(`${primaryButtonClass} justify-self-start no-underline`)
                .children("Back to Credentials"),
          ),
      }),
  })
  .pipe(Component.provide(ImportFromHash.layer.pipe(Layer.provideMerge(AdminClient.layer))));
