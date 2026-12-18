import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import type { RegistrySummary, SyncOp } from "@manifold/contract";
import { Clock, Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Overview } from "../api";
import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import { describeOp, entryIdOf, errorStateOf, stateNames, stateTones } from "../lib/operations";
import { TRACKER_PROVIDERS } from "../lib/registry";
import { REGISTRY_PROVIDERS, providerNames } from "../lib/registry-filters";
import { pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import { buttonClass, isOutboxStale, outboxView, when } from "./parts";

/**
 * The Overview: a glance at the outbox, the ops that are stale or failed, and how much of the
 * registry each tracker and source covers. Every visit reads it fresh; nothing is cached.
 */

const title = pageTitles.Overview;

// SCHEMAS

export const OverviewModel = Schema.Struct({
  overview: Schema.NullOr(Overview),
  /** When the overview was read, to tell a stale outbox. */
  now: Schema.Finite,
  isLoading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export type OverviewModel = typeof OverviewModel.Type;

export const OverviewMessage = UiSchema.TaggedEnum({
  GotOverview: { overview: Overview, now: Schema.Finite },
  FailedLoad: { error: Schema.String },
  ClickedReload: {},
  ClickedOpenNavigation: {},
});
export type OverviewMessage = typeof OverviewMessage.Type;
const Message = OverviewMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const OverviewEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// COMMANDS

class LoadOverview extends Command.Service<LoadOverview>()("admin/overview/LoadOverview", {
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.registry.overview().pipe(
          Effect.zip(Clock.currentTimeMillis),
          Effect.map(([overview, now]) => Message.GotOverview({ overview, now })),
          Effect.catch((error) => Effect.succeed(Message.FailedLoad({ error: errorText(error) }))),
        );
    }),
  );
}

// VIEW

type H = Html.H<OverviewMessage>;

const heading = (h: H, text: string) =>
  h.h2.class("m-0 text-sm font-semibold tracking-tight").children(text);

const cardClass = "grid gap-card rounded-xl bg-surface p-card text-[0.8125rem] inset-shadow-lit";

const failedRow = (h: H, op: SyncOp) => {
  const id = entryIdOf(op);
  const state = errorStateOf(op);
  return h.li.class("grid gap-0.5 border-t pt-2 first:border-t-0 first:pt-0").children(
    h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
      h.span.attr("data-tone", stateTones[state]).class("ui-pill").children(stateNames[state]),
      id === undefined
        ? h.span.class("text-muted-foreground").children("No entry")
        : h.a
            .attr("href", AdminRoute.RegistryEntry.href({ params: { id } }))
            .class(
              "min-w-0 truncate font-medium text-inherit no-underline decoration-dotted underline-offset-4 hover:underline",
            )
            .children(op.entryTitle ?? id),
      h.span.class("text-xs text-muted-foreground").children(describeOp(op)),
    ),
    h.span
      .class("line-clamp-2 break-words text-muted-foreground")
      .children(op.lastError ?? "Marked failed without an error message."),
  );
};

/** Failed ops, newest first, and a stale outbox: what needs a look. */
const attentionView = (h: H, overview: Overview, now: number) => {
  const isStale = isOutboxStale(overview.ops, now);
  if (overview.failedTotal === 0 && !isStale && overview.ops.shelfBlocked === 0) {
    return h.div
      .class("flex items-center gap-3 rounded-xl bg-surface p-card text-sm inset-shadow-lit")
      .children(
        icon(h, CheckmarkCircle02Icon, "size-5 shrink-0 text-success"),
        h.span
          .class("text-muted-foreground")
          .children(
            h.strong.class("font-medium text-foreground").children("Nothing stale or blocked."),
          ),
      );
  }
  const more = overview.failedTotal - overview.failed.length;
  return h.div.class(cardClass).children(
    overview.failed.length === 0
      ? h.p
          .class("m-0 text-muted-foreground")
          .children("No op has failed; the outbox above says what waits.")
      : h.ul
          .class("m-0 grid list-none gap-2 p-0")
          .children(...overview.failed.map((op) => failedRow(h, op))),
    h.a
      .attr("href", AdminRoute.Operations.href())
      .class("justify-self-start text-[0.8125rem] font-medium text-primary hover:underline")
      .children(
        more > 0 ? `${more} more in ${pageTitles.Operations}` : `Open ${pageTitles.Operations}`,
      ),
  );
};

const percentOf = (part: number, whole: number) =>
  whole === 0 ? 0 : Math.round((part / whole) * 100);

/** One provider's row: three cells of the coverage grid, so every bar starts and ends alike. */
const bar = (h: H, label: string, linked: number, active: number) => {
  const percent = percentOf(linked, active);
  return [
    h.span.class("font-medium").children(label),
    h.div
      .attrs({
        role: "meter",
        "aria-label": `${label} coverage`,
        "aria-valuemin": "0",
        "aria-valuemax": String(active),
        "aria-valuenow": String(linked),
      })
      .class("h-2 overflow-hidden rounded-full bg-foreground/10")
      .children(h.div.class("h-full rounded-full bg-primary").style({ width: `${percent}%` })),
    h.span
      .class("text-right text-muted-foreground tabular-nums")
      .children(`${linked.toLocaleString("en")} · ${percent}%`),
  ];
};

const groupLabel = (h: H, text: string) =>
  h.span
    .class(
      "col-span-3 mt-2 text-xs font-medium tracking-wide text-muted-foreground uppercase first:mt-0",
    )
    .children(text);

const sources = REGISTRY_PROVIDERS.filter(
  (provider) => !TRACKER_PROVIDERS.some((tracker) => tracker === provider),
);

/** How many active entries each tracker and source links, out of every active entry. */
const coverageView = (h: H, registry: RegistrySummary) => {
  const { active } = registry;
  const countOf = (provider: string) => registry.providerCounts[provider] ?? 0;
  return h.div
    .class(cardClass)
    .children(
      h.p
        .class("m-0 text-muted-foreground")
        .children(
          h.strong
            .class("font-medium text-foreground tabular-nums")
            .children(`${active.toLocaleString("en")} entries tracked`),
          `, ${registry.fullyLinked.toLocaleString("en")} (${percentOf(registry.fullyLinked, active)}%) on all three trackers`,
          registry.unlinked > 0 && `, ${registry.unlinked.toLocaleString("en")} with no links`,
          ".",
        ),
      h.div
        .class("grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2")
        .children(
          groupLabel(h, "Trackers"),
          ...TRACKER_PROVIDERS.flatMap((provider) =>
            bar(h, providerNames[provider], countOf(provider), active),
          ),
          groupLabel(h, "Sources"),
          ...sources.flatMap((provider) =>
            bar(h, providerNames[provider], countOf(provider), active),
          ),
        ),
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
      h.strong.class("font-semibold text-destructive").children("Loading the overview failed"),
      h.span.class("min-w-0").children(error),
    );

const contentView = (h: H, model: OverviewModel) => {
  const { overview } = model;
  return h.div.class("grid max-w-4xl gap-card").children(
    model.error !== null && errorView(h, model.error),
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
      h.p
        .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-muted-foreground")
        .children(overview === null ? "Loading the overview…" : `Read ${when(model.now)}.`),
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
    overview !== null && [
      h.section
        .class("grid gap-2")
        .children(heading(h, "Outbox"), outboxView(h, overview.ops, model.now)),
      h.section
        .class("grid gap-2")
        .children(heading(h, "Stale or blocked"), attentionView(h, overview, model.now)),
      h.section
        .class("grid gap-2")
        .children(heading(h, "Coverage"), coverageView(h, overview.registry)),
    ],
  );
};

// COMPONENT

export const OverviewPage = Html.component({
  name: "OverviewPage",
  props: Schema.Struct({}),
  model: OverviewModel,
  message: OverviewMessage,
  events: OverviewEvents,
  // Back and forward read it again: the outbox changes on its own.
  restore: false,
})
  .make({
    init: ($) =>
      $.set({ overview: null, now: 0, isLoading: true, error: null }).run(LoadOverview.make({})),
    update: {
      GotOverview: ($, { overview, now }) =>
        $.evolve({ overview, now, isLoading: false, error: null }),
      FailedLoad: ($, { error }) => $.evolve({ isLoading: false, error }),
      ClickedReload: ($) =>
        $.model.isLoading ? $.model : $.evolve({ isLoading: true }).run(LoadOverview.make({})),
      ClickedOpenNavigation: ($) => $.emit(OverviewEvents.RequestedNavigation()),
    },
    view: (h, model) =>
      frame(h, {
        title,
        onOpenNavigation: Message.ClickedOpenNavigation(),
        content: contentView(h, model),
      }),
  })
  .pipe(Component.provide(LoadOverview.layer.pipe(Layer.provideMerge(AdminClient.layer))));
