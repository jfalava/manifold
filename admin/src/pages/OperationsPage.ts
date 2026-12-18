import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { Ledger, sortRows } from "@jfalava/ui-effect-ui/ledger";
import type { LedgerColumn, SortKey } from "@jfalava/ui-effect-ui/ledger";
import { OpsSummary, SyncOp } from "@manifold/contract";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import {
  ERROR_STATES,
  OP_TARGETS,
  describeOp,
  entryIdOf,
  errorStateOf,
  targetNames,
} from "../lib/operations";
import { pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import { buttonClass, smallButtonClass, toast, when } from "./parts";

/**
 * Sync operations: the ops that failed at least once, retrying, failed or blocked, newest first.
 * Each row says what the op was sent to do, links its entry, and has Retry, which queues it
 * again from its first attempt and takes it off the list. State and target filters show once
 * there is more than one error. Above them, the outbox: how many ops wait to sync and since
 * when, and the MangaDex shelf queue, whose rows are not ops. Events are not listed here: an
 * entry's page has its history.
 */

const title = pageTitles.Operations;

// SCHEMAS

const ErrorState = Schema.Literals(ERROR_STATES);
const Target = Schema.Literals(OP_TARGETS);

const SortColumn = Schema.Literals(["updated", "entry", "state"]);
type SortColumn = typeof SortColumn.Type;

const Sort = Schema.Struct({ column: SortColumn, descending: Schema.Boolean });

export const OperationsModel = Schema.Struct({
  ops: Schema.Array(SyncOp),
  /** Every failed op, of which `ops` may hold only the newest. */
  total: Schema.Finite,
  summary: Schema.NullOr(OpsSummary),
  isLoaded: Schema.Boolean,
  isLoading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  states: Schema.Array(ErrorState),
  targets: Schema.Array(Target),
  sort: Schema.NullOr(Sort),
  retrying: Schema.Array(Schema.String),
});
export type OperationsModel = typeof OperationsModel.Type;

export const OperationsMessage = UiSchema.TaggedEnum({
  GotOps: { ops: Schema.Array(SyncOp), total: Schema.Finite, summary: OpsSummary },
  FailedLoad: { error: Schema.String },
  ClickedReload: {},
  ToggledState: { state: ErrorState },
  ToggledTarget: { target: Target },
  ClickedClearFilters: {},
  ChangedSort: { sort: Schema.NullOr(Sort) },
  ClickedRetry: { opId: Schema.String },
  Retried: { opId: Schema.String },
  FailedRetry: { opId: Schema.String, error: Schema.String },
  ClickedOpenNavigation: {},
});
export type OperationsMessage = typeof OperationsMessage.Type;
const Message = OperationsMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const OperationsEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// DERIVED

type Model = OperationsModel;

const matches = (model: Model, op: SyncOp) =>
  (model.states.length === 0 || model.states.includes(errorStateOf(op))) &&
  (model.targets.length === 0 || model.targets.some((target) => target === op.target));

const sortKeys: Record<SortColumn, SortKey<SyncOp>> = {
  updated: (op) => op.updatedAt,
  entry: (op) => op.entryTitle ?? entryIdOf(op) ?? null,
  state: (op) => ERROR_STATES.indexOf(errorStateOf(op)),
};

const rowsOf = (model: Model) =>
  sortRows(
    model.ops.filter((op) => matches(model, op)),
    model.sort,
    sortKeys,
  );

const toggled = <A>(list: ReadonlyArray<A>, item: A) =>
  list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item];

// COMMANDS

class LoadOps extends Command.Service<LoadOps>()("admin/operations/LoadOps", {
  success: OperationsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.operations.list().pipe(
          Effect.map(({ ops, total, summary }) => Message.GotOps({ ops, total, summary })),
          Effect.catch((error) => Effect.succeed(Message.FailedLoad({ error: errorText(error) }))),
        );
    }),
  );
}

class RetryOp extends Command.Service<RetryOp>()("admin/operations/RetryOp", {
  args: { opId: Schema.String },
  success: OperationsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ opId }) =>
        client.operations.retry({ payload: { opId } }).pipe(
          Effect.map(() => Message.Retried({ opId })),
          Effect.catch((error) =>
            Effect.succeed(Message.FailedRetry({ opId, error: errorText(error) })),
          ),
        );
    }),
  );
}

// VIEW

type H = Html.H<OperationsMessage>;

const stateTones: Record<(typeof ERROR_STATES)[number], string> = {
  retrying: "orange",
  failed: "red",
  blocked: "red",
};

const stateNames: Record<(typeof ERROR_STATES)[number], string> = {
  retrying: "Retrying",
  failed: "Failed",
  blocked: "Blocked",
};

const entryCell = (h: H, op: SyncOp) => {
  const id = entryIdOf(op);
  return h.div.class("flex max-w-72 min-w-0 flex-col").children(
    id === undefined
      ? h.span.class("text-muted-foreground").children("No entry")
      : h.a
          .attr("href", AdminRoute.RegistryEntry.href({ params: { id } }))
          .class(
            "truncate font-medium text-inherit no-underline decoration-dotted underline-offset-4 hover:underline max-sm:line-clamp-2 max-sm:whitespace-normal",
          )
          .children(op.entryTitle ?? id),
    h.span.class("text-xs text-muted-foreground").children(describeOp(op)),
  );
};

const retryButton = (h: H, model: Model, op: SyncOp, className = "") => {
  const isRetrying = model.retrying.includes(op.opId);
  return h.button
    .attrs({ type: "button", title: "Queue it again from its first attempt" })
    .disabled(isRetrying)
    .on("click", Message.ClickedRetry({ opId: op.opId }))
    .class(`${smallButtonClass} ${className}`)
    .children(isRetrying ? "Retrying…" : "Retry");
};

/** On phones the Retry column is hidden, and the button sits under the error. */
const errorCell = (h: H, model: Model, op: SyncOp) => {
  const state = errorStateOf(op);
  return h.div
    .class("grid max-w-xl justify-items-start gap-1 sm:min-w-56")
    .children(
      h.span
        .class("flex flex-wrap items-center gap-2")
        .children(
          h.span.attr("data-tone", stateTones[state]).class("ui-pill").children(stateNames[state]),
          h.span
            .class("text-xs text-muted-foreground")
            .children(
              `${op.attempts} ${op.attempts === 1 ? "attempt" : "attempts"} · ${targetNames[op.target]} · from ${op.origin}`,
            ),
        ),
      h.span
        .class("text-[0.8125rem] break-words whitespace-pre-wrap")
        .children(op.lastError ?? "Marked failed without an error message."),
      retryButton(h, model, op, "mt-1 sm:hidden"),
    );
};

const columns = (
  h: H,
  model: Model,
): ReadonlyArray<LedgerColumn<SyncOp, OperationsMessage, SortColumn>> => [
  {
    id: "entry",
    heading: "Entry",
    sortKey: "entry",
    isRowHeader: true,
    cell: (op) => entryCell(h, op),
  },
  {
    id: "state",
    heading: "Error",
    sortKey: "state",
    cell: (op) => errorCell(h, model, op),
  },
  {
    id: "updated",
    heading: "Last attempt",
    sortKey: "updated",
    isDescendingFirst: true,
    className: "whitespace-nowrap max-sm:hidden",
    cell: (op) =>
      h.span
        .class("flex flex-col text-[0.8125rem] tabular-nums")
        .children(
          when(op.updatedAt),
          h.span.class("text-xs text-muted-foreground").children(`queued ${when(op.createdAt)}`),
        ),
  },
  {
    id: "retry",
    heading: "Retry",
    isHeadingHidden: true,
    className: "max-sm:hidden",
    cell: (op) => retryButton(h, model, op),
  },
];

const filtersView = (h: H, model: Model) => {
  const segment = (label: string, count: number, isOn: boolean, onClick: OperationsMessage) =>
    h.button
      .attrs({ type: "button", "aria-pressed": isOn ? "true" : "false" })
      .on("click", onClick)
      .class("ui-segment")
      .children(`${label} (${count})`);
  const states = ERROR_STATES.flatMap((state) => {
    const count = model.ops.filter((op) => errorStateOf(op) === state).length;
    return count === 0
      ? []
      : [
          segment(
            stateNames[state],
            count,
            model.states.includes(state),
            Message.ToggledState({ state }),
          ),
        ];
  });
  const targets = OP_TARGETS.flatMap((target) => {
    const count = model.ops.filter((op) => op.target === target).length;
    return count === 0
      ? []
      : [
          segment(
            targetNames[target],
            count,
            model.targets.includes(target),
            Message.ToggledTarget({ target }),
          ),
        ];
  });
  return h.div
    .attrs({ role: "group", "aria-label": "Filter errors" })
    .class("flex flex-wrap items-center gap-1")
    .children(
      segment(
        "All",
        model.ops.length,
        model.states.length === 0 && model.targets.length === 0,
        Message.ClickedClearFilters(),
      ),
      ...states,
      h.span.attr("aria-hidden", "true").class("mx-1 h-4 w-px bg-border"),
      ...targets,
    );
};

const summaryView = (h: H, model: Model) => {
  const shown = rowsOf(model).length;
  const text = () => {
    if (!model.isLoaded) {
      return "Loading the errors…";
    }
    if (model.ops.length === 0) {
      return "Ops that fail show here until they succeed or are retried.";
    }
    const truncated =
      model.total > model.ops.length ? ` Only the newest ${model.ops.length} are listed.` : "";
    return [
      h.strong
        .class("font-medium text-foreground")
        .children(
          shown === model.ops.length
            ? `${model.total} ${model.total === 1 ? "op" : "ops"} failed`
            : `Showing ${shown} of ${model.ops.length}`,
        ),
      `. AniList ops retry from your device; MAL and MangaDex ones on the Worker.${truncated}`,
    ];
  };
  return h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
    h.p
      .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
      .children(text()),
    h.button
      .attr("type", "button")
      .disabled(model.isLoading)
      .on("click", Message.ClickedReload())
      .class(buttonClass)
      .children(
        icon(h, Refresh01Icon, model.isLoading ? "size-4 animate-spin" : "size-4"),
        model.isLoading ? "Reloading…" : "Reload",
      ),
  );
};

const outboxItem = (h: H, label: string, value: string) =>
  h.span.children(h.span.class("text-muted-foreground").children(`${label} `), value);

/** What waits to sync: ops by their oldest, and the MangaDex shelf queue, which has no op rows. */
const outboxView = (h: H, summary: OpsSummary) => {
  const pending = summary.states.pending ?? 0;
  return h.div
    .attrs({ role: "group", "aria-label": "Outbox" })
    .class("grid gap-1 rounded-xl bg-surface p-card text-[0.8125rem] inset-shadow-lit")
    .children(
      h.div
        .class("flex flex-wrap gap-x-6 gap-y-1 tabular-nums")
        .children(
          outboxItem(
            h,
            "Waiting to sync",
            summary.oldestPendingAt === null
              ? `${pending} ${pending === 1 ? "op" : "ops"}`
              : `${pending} ${pending === 1 ? "op" : "ops"}, the oldest since ${when(summary.oldestPendingAt)}`,
          ),
          outboxItem(
            h,
            "MangaDex shelf",
            `${summary.shelfPending} waiting, ${summary.shelfBlocked} blocked`,
          ),
        ),
      summary.shelfLastBlockedError !== null &&
        h.p
          .class("m-0 break-words text-destructive")
          .children(
            h.strong.class("font-semibold").children("Shelf blocked: "),
            summary.shelfLastBlockedError,
          ),
    );
};

const emptyView = (h: H) =>
  h.div
    .class(
      "flex items-center gap-3 rounded-xl bg-surface p-card text-sm inset-shadow-lit text-muted-foreground",
    )
    .children(
      icon(h, CheckmarkCircle02Icon, "size-5 shrink-0 text-success"),
      h.span.children(
        h.strong.class("font-medium text-foreground").children("No operation errors."),
        " Every sync op has gone through.",
      ),
    );

const errorView = (h: H, error: string) =>
  h.div
    .attr("role", "alert")
    .class(
      "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-destructive/10 px-3 py-2.5 text-[0.8125rem]",
    )
    .children(
      icon(h, Alert02Icon, "size-5 shrink-0 text-destructive"),
      h.strong.class("font-semibold text-destructive").children("Loading the errors failed"),
      h.span.class("min-w-0").children(error),
    );

const contentView = (h: H, model: Model) => {
  const hasOps = model.ops.length > 0;
  const isShelfBlocked = (model.summary?.shelfBlocked ?? 0) > 0;
  return h.div.class("grid gap-card").children(
    model.error !== null && errorView(h, model.error),
    summaryView(h, model),
    model.summary !== null && outboxView(h, model.summary),
    model.isLoaded && !hasOps && !isShelfBlocked && model.error === null && emptyView(h),
    model.ops.length > 1 && filtersView(h, model),
    hasOps &&
      Ledger(h, {
        label: "Operation errors",
        columns: columns(h, model),
        rows: rowsOf(model),
        rowId: (op) => op.opId,
        sort: model.sort,
        sortTo: { message: (sort) => Message.ChangedSort({ sort }) },
        empty: "No errors match these filters.",
      }),
  );
};

// COMPONENT

export const OperationsPage = Html.component({
  name: "OperationsPage",
  props: Schema.Struct({}),
  model: OperationsModel,
  message: OperationsMessage,
  events: OperationsEvents,
  // Back and forward read the errors again: they change on their own.
  restore: false,
})
  .make({
    init: ($) =>
      $.set({
        ops: [],
        total: 0,
        summary: null,
        isLoaded: false,
        isLoading: true,
        error: null,
        states: [],
        targets: [],
        sort: null,
        retrying: [],
      }).run(LoadOps.make({})),
    update: {
      GotOps: ($, { ops, total, summary }) =>
        $.evolve({ ops, total, summary, isLoaded: true, isLoading: false, error: null }),
      FailedLoad: ($, { error }) => $.evolve({ isLoaded: true, isLoading: false, error }),
      ClickedReload: ($) =>
        $.model.isLoading ? $.model : $.evolve({ isLoading: true }).run(LoadOps.make({})),
      ToggledState: ($, { state }) => $.evolve({ states: toggled($.model.states, state) }),
      ToggledTarget: ($, { target }) => $.evolve({ targets: toggled($.model.targets, target) }),
      ClickedClearFilters: ($) => $.evolve({ states: [], targets: [] }),
      ChangedSort: ($, { sort }) => $.evolve({ sort }),
      ClickedRetry: ($, { opId }) =>
        $.model.retrying.includes(opId)
          ? $.model
          : $.evolve({ retrying: [...$.model.retrying, opId] }).run(RetryOp.make({ opId })),
      // A retried op is pending without an error, so it is no longer one of these. The outbox is
      // read again, since the op now waits to sync.
      Retried: ($, { opId }) => {
        const op = $.model.ops.find((item) => item.opId === opId);
        return $.evolve({
          ops: $.model.ops.filter((item) => item.opId !== opId),
          total: Math.max(0, $.model.total - 1),
          retrying: $.model.retrying.filter((item) => item !== opId),
        })
          .run(LoadOps.make({}))
          .send(
            ToastProvider,
            toast(
              `operations-retry-${opId}`,
              "success",
              "Queued again",
              op === undefined ? undefined : describeOp(op),
            ),
          );
      },
      FailedRetry: ($, { opId, error }) =>
        $.evolve({ retrying: $.model.retrying.filter((item) => item !== opId) }).send(
          ToastProvider,
          toast(`operations-retry-${opId}`, "error", "Could not retry the op", error),
        ),
      ClickedOpenNavigation: ($) => $.emit(OperationsEvents.RequestedNavigation()),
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
      Layer.mergeAll(LoadOps.layer, RetryOp.layer).pipe(Layer.provideMerge(AdminClient.layer)),
    ),
  );
