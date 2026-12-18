import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { Ledger, sortRows } from "@jfalava/ui-effect-ui/ledger";
import type { LedgerColumn, SortKey } from "@jfalava/ui-effect-ui/ledger";
import { Omnibar, matchesQuery } from "@jfalava/ui-effect-ui/omnibar";
import type { Condition, Filter } from "@jfalava/ui-effect-ui/omnibar";
import { Toast } from "@jfalava/ui-effect-ui/toast";
import { ListStatus, MangaDexEntryStat, MangaDexLibraryItem } from "@manifold/contract";
import { Clock, Effect, Layer, Option, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import {
  MANGADEX_STATUSES,
  formatMangaDexStatus,
  isMangaDexReadingStatus,
  proxiedCoverUrl,
} from "../lib/mangadex";
import {
  mergeMangaDexStatusShelf,
  patchMangaDexLibraryEntry,
  putMangaDexStats,
  readMangaDexLibraryCache,
  replaceMangaDexLibraryCache,
} from "../lib/mangadex-idb";
import { navigate, pageIndex, pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

/**
 * The MangaDex library: every followed title in one Ledger, filtered from the header's Omnibar
 * (`status:` and `rated:` conditions, and text that matches a title or a MangaDex id). The list
 * and every title's reading stats are kept in this browser's IndexedDB, so a visit opens on the
 * last copy. Check for changes reads statuses and ratings again, and Refetch <status> one shelf.
 * The stats of the page on screen are checked once a visit, which reads a title's chapters again
 * only when MangaDex has new ones; a stat column sorts by the stats kept, and Load all fetches
 * the rest. A row's Refresh reads that title again whole. A status picked in a row goes to
 * MangaDex at once, and the row stays on screen until the filters change. A cover follows the
 * pointer over a title.
 */

const title = pageTitles.MangaDexLibrary;
const omnibarId = "mangadex-library-search";
const perPageOptions = [10, 25, 50, 100] as const;

/** The table's box, which a page change brings back to the top of the screen. */
const Table = Html.ref("MangaDexLibraryTable", "div");
const toTable = HtmlCommand.ScrollIntoView.make({ ref: Table, options: { block: "start" } }).pipe(
  Command.asNoop,
);

// SCHEMAS

const SortColumn = Schema.Literals(["title", "lastRead", "latest", "progress", "rating", "status"]);
type SortColumn = typeof SortColumn.Type;

const Sort = Schema.Struct({ column: SortColumn, descending: Schema.Boolean });

const FilterKey = Schema.Literals(["status", "rated"]);
type FilterKey = typeof FilterKey.Type;

/** One value of a condition; values of one condition match with OR, conditions with AND. */
const AppliedFilter = Schema.Struct({ key: FilterKey, value: Schema.String });
type AppliedFilter = typeof AppliedFilter.Type;

const Library = Schema.Array(MangaDexLibraryItem);
const Stats = Schema.Record(Schema.String, MangaDexEntryStat);
type Stats = typeof Stats.Type;

const StatusChoice = Schema.Union([ListStatus, Schema.Literal("unset")]);

export const MangaDexLibraryModel = Schema.Struct({
  items: Library,
  /** The first copy, from this browser or MangaDex, is in. */
  isLoaded: Schema.Boolean,
  /** When the copy kept in this browser was fetched; null while this browser keeps none. */
  snapshotAt: Schema.NullOr(Schema.Finite),
  /** The time the snapshot's age is measured at, advanced each minute. */
  now: Schema.Finite,
  stats: Stats,
  /** Titles whose stats were asked for this visit, which are not asked for again. */
  checked: Schema.Array(Schema.String),
  /** Stats load for every matching title without any, not only the page on screen. */
  isLoadingAll: Schema.Boolean,
  text: Schema.String,
  filters: Schema.Array(AppliedFilter),
  sort: Schema.NullOr(Sort),
  /** The page asked for, from 0; the view clamps it to the pages there are. */
  page: Schema.Int,
  perPage: Schema.Int,
  /** Titles changed since the filters did, which stay on screen even once they no longer match. */
  kept: Schema.Array(Schema.String),
  /** Titles whose status is being saved. */
  saving: Schema.Array(Schema.String),
  /** Titles being read again from MangaDex. */
  refreshing: Schema.Array(Schema.String),
  isChecking: Schema.Boolean,
  refetching: Schema.NullOr(ListStatus),
  /** What the last refresh failed with, until one succeeds. */
  error: Schema.NullOr(Schema.String),
  /** The cover under the pointer, in viewport pixels. */
  cover: Schema.NullOr(Schema.Struct({ src: Schema.String, x: Schema.Finite, y: Schema.Finite })),
});
export type MangaDexLibraryModel = typeof MangaDexLibraryModel.Type;

const Snapshot = {
  items: Library,
  snapshotAt: Schema.NullOr(Schema.Finite),
  now: Schema.Finite,
};

export const MangaDexLibraryMessage = UiSchema.TaggedEnum({
  GotCache: { ...Snapshot, stats: Stats },
  GotLibrary: Snapshot,
  GotShelf: { ...Snapshot, status: ListStatus, count: Schema.Int },
  FailedRefresh: { error: Schema.String },
  GotStats: { ids: Schema.Array(Schema.String), stats: Stats },
  Ticked: { now: Schema.Finite },
  ClickedCheck: {},
  ClickedLoadAll: {},
  ClickedRefreshTitle: { id: Schema.String },
  GotTitle: { item: MangaDexLibraryItem, stat: Schema.NullOr(MangaDexEntryStat) },
  FailedTitle: { id: Schema.String, error: Schema.String },
  ClickedRefetch: { status: ListStatus },
  PickedStatus: { id: Schema.String, value: Schema.String },
  SavedStatus: { id: Schema.String, status: Schema.String },
  FailedStatus: { id: Schema.String, error: Schema.String },
  ChangedText: { text: Schema.String },
  RemovedFilter: { key: Schema.String },
  PickedCondition: { key: Schema.String, value: Schema.String, text: Schema.String },
  Navigated: { href: Schema.String, isNewTab: Schema.Boolean },
  ChangedSort: { sort: Schema.NullOr(Sort) },
  ClickedPage: { page: Schema.Int },
  ChangedPerPage: { value: Schema.String },
  MovedOverTitle: { src: Schema.String, x: Schema.Finite, y: Schema.Finite },
  LeftTitle: {},
  ClickedOpenNavigation: {},
});
export type MangaDexLibraryMessage = typeof MangaDexLibraryMessage.Type;
const Message = MangaDexLibraryMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const MangaDexLibraryEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// DERIVED

type Item = MangaDexLibraryItem;

const statusOf = (item: Item) => item.status || "unset";

const ratedOf = (item: Item) => {
  if (item.hasRating === undefined) {
    return "unknown";
  }
  return item.hasRating ? "yes" : "no";
};

const ratedOptions = [
  ["yes", "Rated"],
  ["no", "Unrated"],
  ["unknown", "Unknown"],
] as const;

const ratedLabel = (value: string) =>
  ratedOptions.find(([option]) => option === value)?.[1] ?? value;

const filterValue: Record<FilterKey, (item: Item) => string> = {
  status: statusOf,
  rated: ratedOf,
};

/**
 * The typed words, which match a title's words or the start of a MangaDex id; a word with `:` is
 * a condition being typed.
 */
const searchText = (text: string) =>
  text
    .split(/\s+/u)
    .filter((word) => !word.includes(":"))
    .join(" ")
    .trim();

const matches = (model: MangaDexLibraryModel, item: Item) => {
  const byKey = Object.groupBy(model.filters, (filter) => filter.key);
  const keys: ReadonlyArray<FilterKey> = ["status", "rated"];
  const query = searchText(model.text);
  return (
    keys.every((key) => {
      const values = byKey[key];
      return values === undefined || values.some(({ value }) => value === filterValue[key](item));
    }) &&
    (query === "" ||
      matchesQuery(query, item.title ?? "") ||
      item.mangaDexId.startsWith(query.toLowerCase()))
  );
};

const isKept = (model: MangaDexLibraryModel, item: Item) =>
  model.kept.includes(item.mangaDexId) && !matches(model, item);

const statusOrder: ReadonlyArray<string> = MANGADEX_STATUSES;

const sortKeys: Record<SortColumn, SortKey<Item>> = {
  title: (item) => item.title ?? null,
  lastRead: () => null,
  latest: () => null,
  progress: () => null,
  rating: (item) => (item.hasRating === true ? (item.rating ?? 0) : null),
  status: (item) => {
    const index = statusOrder.indexOf(statusOf(item));
    return index === -1 ? statusOrder.length : index;
  },
};

/** The stat columns sort by what has loaded; titles without stats yet go last. */
const keysFor = (stats: Stats): Record<SortColumn, SortKey<Item>> => ({
  ...sortKeys,
  lastRead: (item) => stats[item.mangaDexId]?.lastRead ?? null,
  latest: (item) => stats[item.mangaDexId]?.latestDate ?? null,
  progress: (item) => stats[item.mangaDexId]?.percent ?? null,
});

/** The rows that match (and the kept ones), sorted, and the page of them on screen. */
const derive = (model: MangaDexLibraryModel) => {
  const rows = sortRows(
    model.items.filter((item) => matches(model, item) || model.kept.includes(item.mangaDexId)),
    model.sort,
    keysFor(model.stats),
  );
  const pages = Math.max(1, Math.ceil(rows.length / model.perPage));
  const page = Math.min(model.page, pages - 1);
  const start = page * model.perPage;
  return { rows, pages, page, start, pageRows: rows.slice(start, start + model.perPage) };
};

const statColumns: ReadonlySet<SortColumn> = new Set(["lastRead", "latest", "progress"]);

/**
 * Stats asked for in one request: a title MangaDex has new chapters for costs a feed read, and
 * a short batch answers well inside the API's timeout.
 */
const statsBatch = 25;

/** Matching titles with no stats kept, and those of them not asked for this visit. */
const withoutStats = (model: MangaDexLibraryModel) => {
  const checked = new Set(model.checked);
  const missing = derive(model).rows.filter((item) => model.stats[item.mangaDexId] === undefined);
  return { missing, loadable: missing.filter((item) => !checked.has(item.mangaDexId)) };
};

/**
 * The next ids to read stats for, one batch at a time: the page on screen's not checked this
 * visit, or with Load all, every matching title's that has none.
 */
const missingStats = (model: MangaDexLibraryModel) => {
  if (!model.isLoaded) {
    return [];
  }
  const checked = new Set(model.checked);
  const wanted = model.isLoadingAll ? withoutStats(model).loadable : derive(model).pageRows;
  return wanted
    .map((item) => item.mangaDexId)
    .filter((id) => !checked.has(id))
    .slice(0, statsBatch);
};

/** The one status filter, when it is the only one and a status MangaDex can list. */
const onlyStatus = (filters: ReadonlyArray<AppliedFilter>) => {
  const statuses = filters.filter((filter) => filter.key === "status");
  const [only] = statuses;
  return statuses.length === 1 && only !== undefined && isMangaDexReadingStatus(only.value)
    ? only.value
    : undefined;
};

const notConnected = (error: string) =>
  error.includes("not connected") || error.includes("reauthorization");

const cacheAge = (snapshotAt: number, now: number) => {
  const minutes = Math.floor(Math.max(0, now - snapshotAt) / 60_000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
};

// COMMANDS

const NO_LOCAL_COPY = "This browser can't keep a copy, so the next visit loads it again.";

const snapshotOf = (items: ReadonlyArray<Item>, fetchedAt: number | undefined) =>
  Effect.map(Clock.currentTimeMillis, (now) => ({ items, snapshotAt: fetchedAt ?? null, now }));

/** The copy kept in this browser; none when storage is unavailable. */
const LoadCache = Command.make("LoadMangaDexCache", {}, () =>
  Effect.tryPromise(() => readMangaDexLibraryCache()).pipe(
    Effect.orElseSucceed(() => ({ items: [], meta: undefined, stats: {} })),
    Effect.flatMap(({ items, meta, stats }) =>
      Effect.map(snapshotOf(items, meta?.fetchedAt), (snapshot) =>
        Message.GotCache({ ...snapshot, stats }),
      ),
    ),
  ),
);

const failedRefresh = (error: unknown) => Message.FailedRefresh({ error: errorText(error) });

/**
 * The whole library, kept in this browser in place of the last copy: the API's stored copy on a
 * first visit, or with `check`, statuses and ratings read from MangaDex again.
 */
class LoadLibrary extends Command.Service<LoadLibrary>()("admin/mangadex/LoadLibrary", {
  args: { check: Schema.Boolean },
  success: MangaDexLibraryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ check }) =>
        Effect.gen(function* () {
          const items = yield* check
            ? client.mangadex.check()
            : client.mangadex.library({ query: {} });
          const meta = yield* Effect.promise(() => replaceMangaDexLibraryCache(items));
          return Message.GotLibrary(yield* snapshotOf(items, meta?.fetchedAt));
        }).pipe(Effect.catch((error) => Effect.succeed(failedRefresh(error))));
    }),
  );
}

/** One status's shelf from MangaDex, merged into the library and the copy kept here. */
class RefetchShelf extends Command.Service<RefetchShelf>()("admin/mangadex/RefetchShelf", {
  args: { status: ListStatus, current: Library },
  success: MangaDexLibraryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ status, current }) =>
        Effect.gen(function* () {
          const shelf = yield* client.mangadex.library({ query: { status } });
          const merged = yield* Effect.promise(() =>
            mergeMangaDexStatusShelf(status, shelf, current),
          );
          const snapshot = yield* snapshotOf(merged.items, merged.meta?.fetchedAt);
          return Message.GotShelf({ ...snapshot, status, count: shelf.length });
        }).pipe(Effect.catch((error) => Effect.succeed(failedRefresh(error))));
    }),
  );
}

/** Sets a title's status on MangaDex, then in the copy kept here; `unset` is stored as "". */
class SaveStatus extends Command.Service<SaveStatus>()("admin/mangadex/SaveStatus", {
  args: { id: Schema.String, status: StatusChoice },
  success: MangaDexLibraryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ id, status }) =>
        Effect.gen(function* () {
          yield* client.mangadex.setStatus({ payload: { mangaDexId: id, status } });
          const stored = status === "unset" ? "" : status;
          yield* Effect.promise(() => patchMangaDexLibraryEntry(id, { status: stored }));
          return Message.SavedStatus({ id, status: stored });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(Message.FailedStatus({ id, error: errorText(error) })),
          ),
        );
    }),
  );
}

/** One title read again from MangaDex, whole, and kept in this browser. */
class RefreshTitle extends Command.Service<RefreshTitle>()("admin/mangadex/RefreshTitle", {
  args: { id: Schema.String },
  success: MangaDexLibraryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ id }) =>
        Effect.gen(function* () {
          const { item, stat } = yield* client.mangadex.refreshTitle({
            payload: { mangaDexId: id },
          });
          yield* Effect.promise(() => patchMangaDexLibraryEntry(id, item));
          if (stat !== null) {
            yield* Effect.promise(() => putMangaDexStats({ [id]: stat }));
          }
          return Message.GotTitle({ item, stat });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(Message.FailedTitle({ id, error: errorText(error) })),
          ),
        );
    }),
  );
}

/**
 * Reading stats for `ids`, kept in this browser; a title the server could not read, or a failed
 * request, gets none and keeps what was kept.
 */
const loadStats = (ids: ReadonlyArray<string>) =>
  Stream.fromEffect(
    AdminClient.pipe(
      Effect.flatMap((client) => client.mangadex.stats({ payload: { ids } })),
      Effect.tap((stats) => Effect.promise(() => putMangaDexStats(stats))),
      Effect.orElseSucceed((): Stats => ({})),
      Effect.map((stats) => Message.GotStats({ ids, stats })),
    ),
  );

const toast = (id: string, type: "success" | "error", heading: string, description?: string) =>
  Toast.RequestedAdd({ toast: { id, type, title: heading, description } });

// VIEW

type H = Html.H<MangaDexLibraryMessage>;

const countOf = (items: ReadonlyArray<Item>, key: FilterKey, value: string) =>
  items.filter((item) => filterValue[key](item) === value).length;

const conditionsOf = (model: MangaDexLibraryModel): ReadonlyArray<Condition> => {
  const isApplied = (key: FilterKey, value: string) =>
    model.filters.some((filter) => filter.key === key && filter.value === value);
  const option = (key: FilterKey, value: string, label: string) => ({
    value,
    label: `${label} (${countOf(model.items, key, value)})`,
    selected: isApplied(key, value),
  });
  // Every status MangaDex has, then any other the library holds.
  const statuses = [
    ...new Set([...MANGADEX_STATUSES, ...model.items.map((item) => statusOf(item))]),
  ];
  return [
    {
      key: "status",
      label: "Status",
      options: statuses.map((status) => option("status", status, formatMangaDexStatus(status))),
    },
    {
      key: "rated",
      label: "Rated",
      options: ratedOptions.map(([value, label]) => option("rated", value, label)),
    },
  ];
};

const filterLabels: Record<FilterKey, (value: string) => string> = {
  status: (value) => `Status: ${formatMangaDexStatus(value)}`,
  rated: (value) => `Rated: ${ratedLabel(value)}`,
};

const searchView = (h: H, model: MangaDexLibraryModel) =>
  Omnibar(h, {
    props: {
      id: omnibarId,
      placeholder: "Search pages",
      page: {
        scope: title,
        placeholder: "Title or MangaDex id",
        text: model.text,
        filters: model.filters.map((filter): Filter => ({
          key: `${filter.key}:${filter.value}`,
          label: filterLabels[filter.key](filter.value),
        })),
        conditions: conditionsOf(model),
        submits: false,
      },
      index: pageIndex(),
      results: [],
      searching: false,
      records: false,
      big: false,
      labels: {
        conditionsHint:
          "Statuses match any of those picked; status and rating must both match. Pick one again to remove it, or type it: status:reading.",
      },
    },
    onEmit: {
      ChangedText: ({ text }) => Message.ChangedText({ text }),
      RemovedFilter: ({ key }) => Message.RemovedFilter({ key }),
      PickedCondition: ({ key, value, text }) => Message.PickedCondition({ key, value, text }),
      Navigated: ({ href, isNewTab }) => Message.Navigated({ href, isNewTab }),
      // The page searches as it is typed, and has no records of its own to search.
      SubmittedText: ({ text }) => Message.ChangedText({ text }),
      SearchedRecords: () => undefined,
      SearchedAll: () => undefined,
    },
  });

const errorView = (h: H, error: string) => {
  const isNotConnected = notConnected(error);
  return h.div
    .attr("role", "alert")
    .class(
      "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-destructive/10 px-3 py-2.5 text-[0.8125rem]",
    )
    .children(
      icon(h, Alert02Icon, "size-5 shrink-0 text-destructive"),
      h.strong
        .class("font-semibold text-destructive")
        .children(isNotConnected ? "MangaDex not connected" : "Refresh failed"),
      h.span.class("min-w-0").children(error),
      isNotConnected &&
        h.a
          .attr("href", AdminRoute.Credentials.href())
          .class("underline decoration-dotted underline-offset-4")
          .children("Open Credentials"),
    );
};

const buttonClass =
  "inline-flex h-control shrink-0 items-center gap-control-gap rounded-lg bg-surface px-control-inset text-[0.8125rem] font-medium whitespace-nowrap text-foreground hover:bg-raised disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-surface";

const syncButton = (
  h: H,
  config: Readonly<{ label: string; busyLabel: string; isBusy: boolean; isDisabled: boolean }>,
  onClick: MangaDexLibraryMessage,
) =>
  h.button
    .attr("type", "button")
    .disabled(config.isDisabled)
    .on("click", onClick)
    .class(buttonClass)
    .children(
      icon(h, Refresh01Icon, config.isBusy ? "size-4 animate-spin" : "size-4"),
      config.isBusy ? config.busyLabel : config.label,
    );

/** While a stat column sorts, the titles it cannot rank yet and the button that loads them. */
const withoutStatsView = (h: H, model: MangaDexLibraryModel) => {
  if (!model.isLoaded || model.sort === null || !statColumns.has(model.sort.column)) {
    return undefined;
  }
  const { missing, loadable } = withoutStats(model);
  if (missing.length === 0) {
    return undefined;
  }
  return h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
    h.p
      .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
      .children(
        h.strong
          .class("font-medium text-foreground")
          .children(`${missing.length} ${missing.length === 1 ? "title" : "titles"} without stats`),
        " sort last.",
      ),
    loadable.length > 0 &&
      syncButton(
        h,
        {
          label: "Load all",
          busyLabel: `Loading ${loadable.length}…`,
          isBusy: model.isLoadingAll,
          isDisabled: model.isLoadingAll,
        },
        Message.ClickedLoadAll(),
      ),
  );
};

const toolbarView = (h: H, model: MangaDexLibraryModel) => {
  const { rows } = derive(model);
  const isBusy = model.isChecking || model.refetching !== null;
  const only = onlyStatus(model.filters);
  const kept =
    model.snapshotAt === null
      ? "This browser keeps no copy."
      : `Kept in this browser (snapshot ${cacheAge(model.snapshotAt, model.now)}).`;
  return h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
    h.p
      .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
      .children(
        model.isLoaded
          ? [
              h.strong
                .class("font-medium text-foreground")
                .children(`Showing ${rows.length} of ${model.items.length}`),
              ` followed titles. ${kept} Status changes go to MangaDex at once.`,
            ]
          : "Loading your library…",
      ),
    only !== undefined &&
      syncButton(
        h,
        {
          label: `Refetch ${formatMangaDexStatus(only)}`,
          busyLabel: `Refetching ${formatMangaDexStatus(only)}…`,
          isBusy: model.refetching === only,
          isDisabled: isBusy,
        },
        Message.ClickedRefetch({ status: only }),
      ),
    syncButton(
      h,
      {
        label: "Check for changes",
        busyLabel: "Checking…",
        isBusy: model.isChecking,
        isDisabled: isBusy,
      },
      Message.ClickedCheck(),
    ),
  );
};

const dash = (h: H) => h.span.class("text-faint").children("—");
const pending = (h: H) =>
  h.span
    .attr("aria-label", "Loading")
    .class("inline-block h-2.5 w-10 animate-pulse rounded-sm bg-nested align-middle");

const chapter = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));

const bandOf = (percent: number) => {
  const bands: ReadonlyArray<readonly [number, string]> = [
    [100, "done"],
    [90, "near"],
    [60, "high"],
    [25, "mid"],
  ];
  return bands.find(([floor]) => percent >= floor)?.[1] ?? "low";
};

const statusTones = new Map([
  ["reading", "blue"],
  ["re_reading", "blue"],
  ["completed", "green"],
  ["dropped", "red"],
  ["on_hold", "orange"],
]);

const titleCell = (h: H, model: MangaDexLibraryModel, item: Item) => {
  const src = proxiedCoverUrl(item.coverUrl);
  // A mouse or pen over the title shows the cover; a touch has no hover to end it.
  const hover = (pointer: Html.PointerPayload) =>
    src === undefined || pointer.pointerType === "touch"
      ? undefined
      : Message.MovedOverTitle({ src, x: pointer.x, y: pointer.y });
  return h.div
    .class("flex max-w-96 min-w-0 flex-col")
    .on("pointerenter", hover)
    .on("pointermove", hover)
    .on("pointerleave", Message.LeftTitle())
    .children(
      h.a
        .attrs({
          href: `https://mangadex.org/title/${item.mangaDexId}`,
          target: "_blank",
          rel: "noreferrer",
        })
        .class(
          "truncate font-medium text-inherit no-underline decoration-dotted underline-offset-4 hover:underline max-sm:line-clamp-2 max-sm:whitespace-normal",
        )
        .children(item.title ?? "(untitled)"),
      isKept(model, item)
        ? h.span
            .class("text-xs text-muted-foreground")
            .children(`Now ${formatMangaDexStatus(statusOf(item))}, until the filters change`)
        : h.span
            .class("truncate font-mono text-[0.6875rem] text-faint max-sm:hidden")
            .children(item.mangaDexId),
    );
};

const statusCell = (h: H, model: MangaDexLibraryModel, item: Item) => {
  const current = statusOf(item);
  const choices = MANGADEX_STATUSES.some((status) => status === current)
    ? MANGADEX_STATUSES
    : [...MANGADEX_STATUSES, current];
  return h.select
    .attrs({
      "aria-label": `Status of ${item.title ?? item.mangaDexId}`,
      "data-tone": statusTones.get(current) ?? "plain",
    })
    .disabled(model.saving.includes(item.mangaDexId))
    .class("tone-select")
    .on("change", ({ value }) => Message.PickedStatus({ id: item.mangaDexId, value }))
    .children(
      choices.map((status) =>
        h.option
          .attr("value", status)
          .selected(status === current)
          .children(formatMangaDexStatus(status)),
      ),
    );
};

const refreshCell = (h: H, model: MangaDexLibraryModel, item: Item) => {
  const isRefreshing = model.refreshing.includes(item.mangaDexId);
  const name = item.title ?? item.mangaDexId;
  return h.button
    .attrs({ type: "button", "aria-label": `Refresh ${name}`, title: "Read again from MangaDex" })
    .disabled(isRefreshing)
    .on("click", Message.ClickedRefreshTitle({ id: item.mangaDexId }))
    .class(
      "inline-flex size-control items-center justify-center rounded-lg text-muted-foreground hover:bg-raised hover:text-foreground disabled:cursor-default disabled:hover:bg-transparent",
    )
    .children(icon(h, Refresh01Icon, isRefreshing ? "size-4 animate-spin" : "size-4"));
};

const columns = (
  h: H,
  model: MangaDexLibraryModel,
): ReadonlyArray<LedgerColumn<Item, MangaDexLibraryMessage, SortColumn>> => {
  const stat = (item: Item) => model.stats[item.mangaDexId];
  // A title asked for this visit that got no stats shows a dash, not a loading bar.
  const unknown = (item: Item) => (model.checked.includes(item.mangaDexId) ? dash(h) : pending(h));
  return [
    {
      id: "title",
      heading: "Title",
      sortKey: "title",
      isRowHeader: true,
      cell: (item) => titleCell(h, model, item),
    },
    {
      id: "lastRead",
      heading: "Last read",
      sortKey: "lastRead",
      isDescendingFirst: true,
      align: "end",
      className: "max-sm:hidden",
      cell: (item) => {
        const value = stat(item);
        if (value === undefined) {
          return unknown(item);
        }
        return value.lastRead === null ? dash(h) : chapter(value.lastRead);
      },
    },
    {
      id: "latest",
      heading: "Latest",
      sortKey: "latest",
      isDescendingFirst: true,
      className: "whitespace-nowrap max-sm:hidden",
      cell: (item) => {
        const value = stat(item);
        if (value === undefined) {
          return unknown(item);
        }
        if (value.latestChapter === null && value.latestDate === null) {
          return dash(h);
        }
        return [
          h.span
            .class("tabular-nums")
            .children(value.latestChapter === null ? "—" : chapter(value.latestChapter)),
          value.latestDate !== null &&
            h.span
              .class("ml-1.5 font-mono text-[0.6875rem] text-muted-foreground")
              .children(value.latestDate),
        ];
      },
    },
    {
      id: "progress",
      heading: "Caught up",
      sortKey: "progress",
      isDescendingFirst: true,
      align: "end",
      cell: (item) => {
        const value = stat(item);
        if (value === undefined) {
          return unknown(item);
        }
        const { percent, readChapters, totalListed } = value;
        if (percent === null) {
          return dash(h);
        }
        return h.span
          .attrs({
            "data-band": bandOf(percent),
            title:
              readChapters === null || totalListed === null
                ? undefined
                : `${readChapters} read of ${totalListed} listed`,
          })
          .class("caught-up")
          .children(`${percent}%`);
      },
    },
    {
      id: "rating",
      heading: "Rating",
      sortKey: "rating",
      isDescendingFirst: true,
      align: "end",
      className: "max-sm:hidden",
      cell: (item) => {
        if (item.hasRating === undefined) {
          return dash(h);
        }
        return item.hasRating
          ? String(item.rating ?? "Rated")
          : h.span.class("text-faint").children("Unrated");
      },
    },
    {
      id: "status",
      heading: "Status",
      sortKey: "status",
      cell: (item) => statusCell(h, model, item),
    },
    {
      id: "refresh",
      heading: "Refresh",
      isHeadingHidden: true,
      className: "w-control",
      cell: (item) => refreshCell(h, model, item),
    },
  ];
};

const emptyText = (model: MangaDexLibraryModel) => {
  if (!model.isLoaded) {
    return "Loading your library…";
  }
  return model.items.length === 0
    ? "Your MangaDex library is empty."
    : "No titles match these filters.";
};

const tableView = (h: H, model: MangaDexLibraryModel) =>
  Ledger(h, {
    label: "MangaDex library",
    columns: columns(h, model),
    rows: derive(model).pageRows,
    rowId: (item) => item.mangaDexId,
    sort: model.sort,
    sortTo: { message: (sort) => Message.ChangedSort({ sort }) },
    empty: emptyText(model),
    rowClass: (item) => (isKept(model, item) ? "bg-surface/70" : undefined),
  });

const pagerView = (h: H, model: MangaDexLibraryModel) => {
  const { rows, pages, page, start, pageRows } = derive(model);
  const pageButton = (label: string, data: typeof ArrowLeft01Icon, to: number) =>
    h.button
      .attrs({ type: "button", "aria-label": label })
      .disabled(to < 0 || to >= pages)
      .on("click", Message.ClickedPage({ page: to }))
      .class(`${buttonClass} w-control justify-center px-0`)
      .children(icon(h, data, "size-4"));
  return h.nav
    .attr("aria-label", "Pages")
    .class("flex flex-wrap items-center justify-end gap-2 text-[0.8125rem] text-muted-foreground")
    .children(
      h.span
        .class("tabular-nums")
        .children(
          rows.length === 0
            ? "0 of 0"
            : `${start + 1}–${start + pageRows.length} of ${rows.length}`,
        ),
      h.select
        .attr("aria-label", "Titles per page")
        .class("h-control rounded-lg border-0 bg-surface px-2 text-[0.8125rem] text-foreground")
        .on("change", ({ value }) => Message.ChangedPerPage({ value }))
        .children(
          perPageOptions.map((option) =>
            h.option
              .attr("value", String(option))
              .selected(option === model.perPage)
              .children(`${option} per page`),
          ),
        ),
      pageButton("Previous page", ArrowLeft01Icon, page - 1),
      pageButton("Next page", ArrowRight01Icon, page + 1),
    );
};

// COMPONENT

const changedFilters = (filters: ReadonlyArray<AppliedFilter>) =>
  ({ filters, kept: [], page: 0 }) as const;

export const MangaDexLibraryPage = Html.component({
  name: "MangaDexLibraryPage",
  props: Schema.Struct({}),
  model: MangaDexLibraryModel,
  message: MangaDexLibraryMessage,
  events: MangaDexLibraryEvents,
  // Back and forward bring the filters and the list back; work that was running is gone.
  restore: (model) => ({
    ...model,
    saving: [],
    refreshing: [],
    isChecking: false,
    isLoadingAll: false,
    refetching: null,
    cover: null,
  }),
})
  .make({
    init: ($) =>
      $.set({
        items: [],
        isLoaded: false,
        snapshotAt: null,
        now: 0,
        stats: {},
        checked: [],
        isLoadingAll: false,
        text: "",
        filters: [],
        sort: null,
        page: 0,
        perPage: 25,
        kept: [],
        saving: [],
        refreshing: [],
        isChecking: false,
        refetching: null,
        error: null,
        cover: null,
      }).run(LoadCache.make({})),
    update: {
      // An empty copy (a first visit, or storage that keeps nothing) loads from the API.
      GotCache: ($, { items, snapshotAt, now, stats }) => {
        if (items.length > 0) {
          return $.evolve({ items, snapshotAt, now, stats, isLoaded: true });
        }
        return $.model.items.length > 0
          ? $.evolve({ isLoaded: true })
          : $.evolve({ isChecking: true }).run(LoadLibrary.make({ check: false }));
      },
      // The kept stats stay on screen while the page's are checked again.
      GotLibrary: ($, { items, snapshotAt, now }) =>
        $.evolve({
          items,
          snapshotAt,
          now,
          checked: [],
          isLoaded: true,
          isChecking: false,
          error: null,
        }).send(
          ToastProvider,
          toast(
            "mangadex-refresh",
            "success",
            $.model.items.length === 0
              ? `Loaded ${items.length} titles`
              : `Checked ${items.length} titles on MangaDex`,
            snapshotAt === null ? NO_LOCAL_COPY : undefined,
          ),
        ),
      GotShelf: ($, { items, snapshotAt, now, status, count }) =>
        $.evolve({ items, snapshotAt, now, refetching: null, error: null }).send(
          ToastProvider,
          toast(
            "mangadex-refresh",
            "success",
            `Refetched ${formatMangaDexStatus(status)}: ${count} on the shelf`,
            snapshotAt === null ? NO_LOCAL_COPY : undefined,
          ),
        ),
      FailedRefresh: ($, { error }) =>
        $.evolve({ isLoaded: true, isChecking: false, refetching: null, error }),
      // Load all ends once no matching title is left to ask for.
      GotStats: ($, { ids, stats }) => {
        const next = {
          ...$.model,
          stats: { ...$.model.stats, ...stats },
          checked: [...$.model.checked, ...ids],
        };
        return $.evolve({
          stats: next.stats,
          checked: next.checked,
          isLoadingAll: next.isLoadingAll && missingStats(next).length > 0,
        });
      },
      Ticked: ($, { now }) => $.evolve({ now }),
      ClickedCheck: ($) =>
        $.model.isChecking || $.model.refetching !== null
          ? $.model
          : $.evolve({ isChecking: true }).run(LoadLibrary.make({ check: true })),
      ClickedLoadAll: ($) => $.evolve({ isLoadingAll: true }),
      ClickedRefreshTitle: ($, { id }) =>
        $.model.refreshing.includes(id)
          ? $.model
          : $.evolve({ refreshing: [...$.model.refreshing, id] }).run(RefreshTitle.make({ id })),
      GotTitle: ($, { item, stat }) =>
        $.evolve({
          items: $.model.items.map((entry) =>
            entry.mangaDexId === item.mangaDexId ? item : entry,
          ),
          stats: stat === null ? $.model.stats : { ...$.model.stats, [item.mangaDexId]: stat },
          refreshing: $.model.refreshing.filter((entry) => entry !== item.mangaDexId),
          kept: $.model.kept.includes(item.mangaDexId)
            ? $.model.kept
            : [...$.model.kept, item.mangaDexId],
        }).send(
          ToastProvider,
          toast(
            `mangadex-title-${item.mangaDexId}`,
            "success",
            `Refreshed ${item.title ?? item.mangaDexId}`,
          ),
        ),
      FailedTitle: ($, { id, error }) =>
        $.evolve({ refreshing: $.model.refreshing.filter((entry) => entry !== id) }).send(
          ToastProvider,
          toast(`mangadex-title-${id}`, "error", "Could not refresh the title", error),
        ),
      ClickedRefetch: ($, { status }) =>
        $.model.isChecking || $.model.refetching !== null
          ? $.model
          : $.evolve({ refetching: status }).run(
              RefetchShelf.make({ status, current: $.model.items }),
            ),
      PickedStatus: ($, { id, value }) => {
        const status = Schema.decodeUnknownOption(StatusChoice)(value);
        const item = $.model.items.find((entry) => entry.mangaDexId === id);
        if (Option.isNone(status) || item === undefined || $.model.saving.includes(id)) {
          return $.model;
        }
        return statusOf(item) === status.value
          ? $.model
          : $.evolve({ saving: [...$.model.saving, id] }).run(
              SaveStatus.make({ id, status: status.value }),
            );
      },
      SavedStatus: ($, { id, status }) => {
        const item = $.model.items.find((entry) => entry.mangaDexId === id);
        return $.evolve({
          items: $.model.items.map((entry) =>
            entry.mangaDexId === id ? { ...entry, status } : entry,
          ),
          saving: $.model.saving.filter((entry) => entry !== id),
          kept: $.model.kept.includes(id) ? $.model.kept : [...$.model.kept, id],
        }).send(
          ToastProvider,
          toast(
            `mangadex-status-${id}`,
            "success",
            `${item?.title ?? id} is now ${formatMangaDexStatus(status)}`,
          ),
        );
      },
      FailedStatus: ($, { id, error }) =>
        $.evolve({
          saving: $.model.saving.filter((entry) => entry !== id),
          error: notConnected(error) ? error : $.model.error,
        }).send(
          ToastProvider,
          toast(`mangadex-status-${id}`, "error", "Could not change the status", error),
        ),
      ChangedText: ($, { text }) =>
        searchText(text) === searchText($.model.text)
          ? $.evolve({ text })
          : $.evolve({ text, kept: [], page: 0 }),
      RemovedFilter: ($, { key }) =>
        $.evolve(
          changedFilters(
            $.model.filters.filter((filter) => `${filter.key}:${filter.value}` !== key),
          ),
        ),
      // Picking an applied value again removes it.
      PickedCondition: ($, { key, value, text }) => {
        const parsed = Schema.decodeUnknownOption(FilterKey)(key);
        if (Option.isNone(parsed)) {
          return $.model;
        }
        const isApplied = $.model.filters.some(
          (filter) => filter.key === key && filter.value === value,
        );
        return $.evolve({
          text,
          ...changedFilters(
            isApplied
              ? $.model.filters.filter((filter) => !(filter.key === key && filter.value === value))
              : [...$.model.filters, { key: parsed.value, value }],
          ),
        });
      },
      Navigated: ($, { href, isNewTab }) => $.run(navigate(href, isNewTab)),
      ChangedSort: ($, { sort }) => $.evolve({ sort, page: 0 }),
      ClickedPage: ($, { page }) => $.evolve({ page: Math.max(0, page) }).run(toTable),
      ChangedPerPage: ($, { value }) => {
        const perPage = perPageOptions.find((option) => String(option) === value);
        return perPage === undefined ? $.model : $.evolve({ perPage, page: 0 }).run(toTable);
      },
      MovedOverTitle: ($, cover) => $.evolve({ cover }),
      LeftTitle: ($) => ($.model.cover === null ? $.model : $.evolve({ cover: null })),
      ClickedOpenNavigation: ($) => $.emit(MangaDexLibraryEvents.RequestedNavigation()),
    },
    subscriptions: ({ model }) => {
      const missing = missingStats(model);
      return [
        // Keyed by the ids it asks for: a change of page or sort drops a request it no longer needs.
        missing.length > 0 && Subscription.make("mangadex-stats", missing, loadStats),
        model.snapshotAt !== null &&
          Subscription.make(
            "mangadex-snapshot-age",
            Stream.tick("1 minute").pipe(
              Stream.mapEffect(() => Clock.currentTimeMillis),
              Stream.map((now) => Message.Ticked({ now })),
            ),
          ),
        // A cover left under the pointer goes once the page moves under it.
        model.cover !== null && HtmlSubscription.onWindow("scroll", Message.LeftTitle()),
        model.cover !== null && HtmlSubscription.onWindow("resize", Message.LeftTitle()),
      ];
    },
    view: (h, model) =>
      frame(h, {
        title,
        onOpenNavigation: Message.ClickedOpenNavigation(),
        search: searchView(h, model),
        content: h.div.class("grid gap-card").children(
          model.error !== null && errorView(h, model.error),
          toolbarView(h, model),
          withoutStatsView(h, model),
          // Clear of the sticky header, which takes two rows on phones.
          h.div.ref(Table).class("scroll-mt-28 md:scroll-mt-18").children(tableView(h, model)),
          pagerView(h, model),
          model.cover !== null &&
            h.img
              .attrs({ src: model.cover.src, alt: "", decoding: "async" })
              .class("hover-cover")
              .style({ "--x": `${model.cover.x}px`, "--y": `${model.cover.y}px` }),
        ),
      }),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        LoadLibrary.layer,
        RefetchShelf.layer,
        SaveStatus.layer,
        RefreshTitle.layer,
      ).pipe(Layer.provideMerge(AdminClient.layer)),
    ),
  );
