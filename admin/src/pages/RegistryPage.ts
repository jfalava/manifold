import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { Ledger, sortRows } from "@jfalava/ui-effect-ui/ledger";
import type { LedgerColumn, SortKey } from "@jfalava/ui-effect-ui/ledger";
import { Omnibar } from "@jfalava/ui-effect-ui/omnibar";
import type { Condition, Filter } from "@jfalava/ui-effect-ui/omnibar";
import { ListState, ListStatus, RegistryListEntry } from "@manifold/contract";
import { Effect, Layer, Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import { proxiedCoverUrl } from "../lib/mangadex";
import { readMangaDexLibraryCache } from "../lib/mangadex-idb";
import {
  REGISTRY_PROVIDERS,
  REGISTRY_STATUSES,
  STATUS_FILTERS,
  filterKeyNames,
  filterOptions,
  filterValueName,
  matchesRegistryFilters,
  providerCodes,
  providerNames,
  searchText,
  statusNames,
  statusOf,
  typedCondition,
} from "../lib/registry-filters";
import type { RegistryFilterKey } from "../lib/registry-filters";
import { SaveListStateInput } from "../lib/registry-inputs";
import { navigate, pageIndex, pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import { buttonClass, statusTones, toast } from "./parts";

/**
 * The registry: every entry in one Ledger, filtered from the header's Omnibar by `status:`,
 * `has:` and `missing:` (see lib/registry-filters.ts) and by text. Tombstoned entries show only
 * under Status: Tombstoned. A row's status, score and volumes save as they change; its title
 * opens the entry's page for the rest. A row changed here stays on screen until the filters
 * change. A cover from the MangaDex library kept in this browser follows the pointer over a title.
 */

const title = pageTitles.Registry;
const omnibarId = "registry-search";
const perPageOptions = [25, 50, 100, 250] as const;

/** The table's box, which a page change brings back to the top of the screen. */
const Table = Html.ref("RegistryTable", "div");
const toTable = HtmlCommand.ScrollIntoView.make({ ref: Table, options: { block: "start" } }).pipe(
  Command.asNoop,
);

// SCHEMAS

const SortColumn = Schema.Literals(["title", "status", "score", "volumes", "progress"]);
type SortColumn = typeof SortColumn.Type;

const Sort = Schema.Struct({ column: SortColumn, descending: Schema.Boolean });

const FilterKey = Schema.Literals(["status", "has", "missing"]);

const AppliedFilter = Schema.Struct({ key: FilterKey, value: Schema.String });
type AppliedFilter = typeof AppliedFilter.Type;

/** The numbers a row edits in place. */
const CellField = Schema.Literals(["score", "volumes"]);
type CellField = typeof CellField.Type;

const StatusChoice = Schema.Union([ListStatus, Schema.Literal("unset")]);

export const RegistryModel = Schema.Struct({
  entries: Schema.Array(RegistryListEntry),
  isLoaded: Schema.Boolean,
  isLoading: Schema.Boolean,
  /** What the last load failed with, until one succeeds. */
  error: Schema.NullOr(Schema.String),
  text: Schema.String,
  filters: Schema.Array(AppliedFilter),
  sort: Schema.NullOr(Sort),
  /** The page asked for, from 0; the view clamps it to the pages there are. */
  page: Schema.Int,
  perPage: Schema.Int,
  /** Entries changed since the filters did, which stay on screen once they no longer match. */
  kept: Schema.Array(Schema.String),
  /** Fields being saved, as `id:field`. */
  saving: Schema.Array(Schema.String),
  /** What is typed in a number cell, as `id:field`, until it saves or Escape drops it. */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** Number cells whose typed value was refused, as `id:field`. */
  invalid: Schema.Array(Schema.String),
  /** Cover URLs by MangaDex id, from the MangaDex library kept in this browser. */
  covers: Schema.Record(Schema.String, Schema.String),
  /** The cover under the pointer, in viewport pixels. */
  cover: Schema.NullOr(Schema.Struct({ src: Schema.String, x: Schema.Finite, y: Schema.Finite })),
});
export type RegistryModel = typeof RegistryModel.Type;

export const RegistryMessage = UiSchema.TaggedEnum({
  GotRegistry: { entries: Schema.Array(RegistryListEntry) },
  FailedLoad: { error: Schema.String },
  GotCovers: { covers: Schema.Record(Schema.String, Schema.String) },
  ClickedReload: {},
  PickedStatus: { id: Schema.String, value: Schema.String },
  TypedCell: { id: Schema.String, field: CellField, value: Schema.String },
  CommittedCell: { id: Schema.String, field: CellField },
  RevertedCell: { id: Schema.String, field: CellField },
  SavedState: { id: Schema.String, field: Schema.String, state: ListState },
  FailedSave: { id: Schema.String, field: Schema.String, error: Schema.String },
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
export type RegistryMessage = typeof RegistryMessage.Type;
const Message = RegistryMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const RegistryEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// DERIVED

type Entry = RegistryListEntry;

const cellKey = (id: string, field: string) => `${id}:${field}`;

const isTombstoned = (entry: Entry) => entry.tombstoned === true;

const matches = (model: RegistryModel, entry: Entry) =>
  matchesRegistryFilters(entry, model.text, model.filters);

const isKept = (model: RegistryModel, entry: Entry) =>
  model.kept.includes(entry.id) && !matches(model, entry);

const statusOrder: ReadonlyArray<string> = STATUS_FILTERS;

const sortKeys: Record<SortColumn, SortKey<Entry>> = {
  title: (entry) => entry.title,
  status: (entry) => statusOrder.indexOf(statusOf(entry)),
  score: (entry) => entry.state?.score ?? null,
  volumes: (entry) => entry.state?.volumeProgress ?? null,
  progress: (entry) => entry.progress?.chapterNumber ?? null,
};

/** The rows that match (and the kept ones), sorted, and the page of them on screen. */
const derive = (model: RegistryModel) => {
  const rows = sortRows(
    model.entries.filter((entry) => matches(model, entry) || model.kept.includes(entry.id)),
    model.sort,
    sortKeys,
  );
  const pages = Math.max(1, Math.ceil(rows.length / model.perPage));
  const page = Math.min(model.page, pages - 1);
  const start = page * model.perPage;
  return { rows, pages, page, start, pageRows: rows.slice(start, start + model.perPage) };
};

const storedNumber = (entry: Entry, field: CellField) =>
  field === "score" ? entry.state?.score : entry.state?.volumeProgress;

const fieldNames: Record<CellField, string> = { score: "Score", volumes: "Volumes" };

/**
 * A number cell's text as a value to save: null when emptied, or the reason it is refused. A
 * score is any number from 0; volumes a whole number from 0, as AniList stores them.
 */
const parseCell = (
  field: CellField,
  text: string,
): { value: number | null } | { error: string } => {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { value: null };
  }
  const value = Number(trimmed);
  if (field === "volumes") {
    return /^\d+$/u.test(trimmed) ? { value } : { error: "A whole number, 0 or more." };
  }
  return Number.isFinite(value) && value >= 0 ? { value } : { error: "A number, 0 or more." };
};

/** The registry's own message for an entry; a title, or its id where it has none. */
const nameOf = (entry: Entry | undefined, id: string) => entry?.title ?? id;

// COMMANDS

/** The whole registry, which the API pages through. */
class LoadRegistry extends Command.Service<LoadRegistry>()("admin/registry/LoadRegistry", {
  success: RegistryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.registry.list().pipe(
          Effect.map(({ entries, error }) =>
            error === undefined ? Message.GotRegistry({ entries }) : Message.FailedLoad({ error }),
          ),
          Effect.catch((error) => Effect.succeed(Message.FailedLoad({ error: errorText(error) }))),
        );
    }),
  );
}

/** Covers by MangaDex id, from the MangaDex library page's copy in this browser; none without one. */
const LoadCovers = Command.make("LoadRegistryCovers", {}, () =>
  Effect.tryPromise(() => readMangaDexLibraryCache()).pipe(
    Effect.map(({ items }) =>
      Object.fromEntries(
        items.flatMap((item) => {
          const src = proxiedCoverUrl(item.coverUrl);
          return src === undefined ? [] : [[item.mangaDexId, src] as const];
        }),
      ),
    ),
    Effect.orElseSucceed(() => ({})),
    Effect.map((covers) => Message.GotCovers({ covers })),
  ),
);

/** One field of an entry's list state, sent to the API and on to the linked trackers. */
class SaveState extends Command.Service<SaveState>()("admin/registry/SaveState", {
  args: { input: SaveListStateInput, field: Schema.String },
  success: RegistryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return ({ input, field }) =>
        client.registry.saveListState({ payload: input }).pipe(
          Effect.map((state) => Message.SavedState({ id: input.entryId, field, state })),
          Effect.catch((error) =>
            Effect.succeed(
              Message.FailedSave({ id: input.entryId, field, error: errorText(error) }),
            ),
          ),
        );
    }),
  );
}

// VIEW

type H = Html.H<RegistryMessage>;

const live = (model: RegistryModel) => model.entries.filter((entry) => !isTombstoned(entry));

const isLinked = (entry: Entry, provider: string) =>
  entry.providers.some((link) => link.provider === provider);

const countOf = (model: RegistryModel, key: RegistryFilterKey, value: string) => {
  if (key === "status") {
    return model.entries.filter((entry) => statusOf(entry) === value).length;
  }
  const entries = live(model);
  if (key === "has") {
    return entries.filter((entry) => isLinked(entry, value)).length;
  }
  return entries.filter((entry) =>
    value === "all" ? entry.providers.length === 0 : !isLinked(entry, value),
  ).length;
};

const keys: ReadonlyArray<RegistryFilterKey> = ["status", "has", "missing"];

const conditionsOf = (model: RegistryModel): ReadonlyArray<Condition> =>
  keys.map((key) => ({
    key,
    label: filterKeyNames[key],
    options: filterOptions[key].map((value) => ({
      value,
      label: `${filterValueName(value)} (${countOf(model, key, value)})`,
      selected: model.filters.some((filter) => filter.key === key && filter.value === value),
    })),
  }));

const searchView = (h: H, model: RegistryModel) =>
  Omnibar(h, {
    props: {
      id: omnibarId,
      placeholder: "Search pages",
      page: {
        scope: title,
        placeholder: "Title, id or source",
        text: model.text,
        filters: model.filters.map((filter): Filter => ({
          key: `${filter.key}:${filter.value}`,
          label: `${filterKeyNames[filter.key]}: ${filterValueName(filter.value)}`,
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
          "Statuses and Has match any of those picked, Missing all of them; different conditions must all match. Tombstoned entries show only with Status: Tombstoned. Pick again to remove, or type it: missing:mal.",
      },
    },
    onEmit: {
      ChangedText: ({ text }) => Message.ChangedText({ text }),
      RemovedFilter: ({ key }) => Message.RemovedFilter({ key }),
      PickedCondition: ({ key, value, text }) => Message.PickedCondition({ key, value, text }),
      Navigated: ({ href, isNewTab }) => Message.Navigated({ href, isNewTab }),
      // The page filters as it is typed, and has no records of its own to search.
      SubmittedText: ({ text }) => Message.ChangedText({ text }),
      SearchedRecords: () => undefined,
      SearchedAll: () => undefined,
    },
  });

const errorView = (h: H, error: string) =>
  h.div
    .attr("role", "alert")
    .class(
      "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-destructive/10 px-3 py-2.5 text-[0.8125rem]",
    )
    .children(
      icon(h, Alert02Icon, "size-5 shrink-0 text-destructive"),
      h.strong.class("font-semibold text-destructive").children("Loading the registry failed"),
      h.span.class("min-w-0").children(error),
    );

const toolbarView = (h: H, model: RegistryModel) => {
  const { rows } = derive(model);
  const liveCount = live(model).length;
  const tombstoned = model.entries.length - liveCount;
  const showsTombstoned = model.filters.some(
    (filter) => filter.key === "status" && filter.value === "tombstoned",
  );
  return h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
    h.p
      .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-pretty text-muted-foreground")
      .children(
        model.isLoaded
          ? [
              h.strong
                .class("font-medium text-foreground")
                .children(`Showing ${rows.length} of ${liveCount}`),
              " entries",
              tombstoned > 0 && !showsTombstoned ? `, and ${tombstoned} tombstoned left out` : "",
              ". Status, score and volumes save as you change them; open a title for the rest.",
            ]
          : "Loading the registry…",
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
  );
};

const dash = (h: H) => h.span.class("text-faint").children("—");

const titleCell = (h: H, model: RegistryModel, entry: Entry) => {
  const mangaDexId = entry.providers.find((link) => link.provider === "mangadex")?.externalId;
  const src = mangaDexId === undefined ? undefined : model.covers[mangaDexId];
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
        .attr("href", AdminRoute.RegistryEntry.href({ params: { id: entry.id } }))
        .class(
          "truncate font-medium text-inherit no-underline decoration-dotted underline-offset-4 hover:underline max-sm:line-clamp-2 max-sm:whitespace-normal",
        )
        .children(entry.title),
      isKept(model, entry)
        ? h.span
            .class("text-xs text-muted-foreground")
            .children("Changed, kept until the filters change")
        : h.span
            .class("truncate font-mono text-[0.6875rem] text-faint max-sm:hidden")
            .children(entry.id),
    );
};

const linksCell = (h: H, entry: Entry) =>
  h.div.class("flex gap-1").children(
    REGISTRY_PROVIDERS.map((provider) => {
      const link = entry.providers.find((item) => item.provider === provider);
      const name = providerNames[provider];
      return h.span
        .attrs({
          title:
            link === undefined
              ? `Not linked to ${name}`
              : `${name}: ${link.externalId}${link.sourceName === undefined ? "" : ` (source ${link.sourceName})`}`,
          "data-off": link === undefined ? "" : undefined,
        })
        .class("link-chip")
        .children(providerCodes[provider]);
    }),
  );

const statusCell = (h: H, model: RegistryModel, entry: Entry) => {
  if (isTombstoned(entry)) {
    return h.span.attr("data-tone", "plain").class("ui-pill").children(statusNames.tombstoned);
  }
  const current = statusOf(entry);
  return h.select
    .attrs({
      "aria-label": `Status of ${entry.title}`,
      "data-tone": statusTones.get(current) ?? "plain",
    })
    .disabled(model.saving.includes(cellKey(entry.id, "status")))
    .class("tone-select")
    .on("change", ({ value }) => Message.PickedStatus({ id: entry.id, value }))
    .children(
      [...REGISTRY_STATUSES, "unset" as const].map((status) =>
        h.option
          .attr("value", status)
          .selected(status === current)
          .children(statusNames[status]),
      ),
    );
};

const cellKeys: ReadonlyMap<string, "CommittedCell" | "RevertedCell"> = new Map([
  ["Enter", "CommittedCell"],
  ["Escape", "RevertedCell"],
]);

const numberCell = (h: H, model: RegistryModel, entry: Entry, field: CellField) => {
  const key = cellKey(entry.id, field);
  const stored = storedNumber(entry, field);
  const isSaving = model.saving.includes(key);
  return h.input
    .attrs({
      type: "text",
      inputmode: field === "score" ? "decimal" : "numeric",
      placeholder: "—",
      autocomplete: "off",
      "aria-label": `${fieldNames[field]} of ${entry.title}`,
      "aria-invalid": model.invalid.includes(key) ? "true" : undefined,
      "data-saving": isSaving ? "" : undefined,
    })
    .value(model.drafts[key] ?? (stored === undefined ? "" : String(stored)))
    .disabled(isSaving || isTombstoned(entry))
    .class("cell-input")
    .on("input", ({ value }) => Message.TypedCell({ id: entry.id, field, value }))
    .on("keydown", ({ key: pressed }) => {
      const tag = cellKeys.get(pressed);
      return tag === undefined ? undefined : Message[tag]({ id: entry.id, field });
    })
    .on("blur", Message.CommittedCell({ id: entry.id, field }));
};

const progressCell = (h: H, entry: Entry) => {
  const { progress } = entry;
  if (progress === undefined) {
    return dash(h);
  }
  const chapter = progress.chapterNumber === undefined ? "Ch. ?" : `Ch. ${progress.chapterNumber}`;
  const volume = progress.volumeNumber === undefined ? "" : ` · Vol. ${progress.volumeNumber}`;
  return h.span
    .class("flex flex-col")
    .children(
      h.span.class("tabular-nums whitespace-nowrap").children(`${chapter}${volume}`),
      progress.provider !== undefined &&
        h.span
          .class("text-[0.6875rem] text-muted-foreground")
          .children(filterValueName(progress.provider)),
    );
};

const columns = (
  h: H,
  model: RegistryModel,
): ReadonlyArray<LedgerColumn<Entry, RegistryMessage, SortColumn>> => [
  {
    id: "title",
    heading: "Title",
    sortKey: "title",
    isRowHeader: true,
    cell: (entry) => titleCell(h, model, entry),
  },
  {
    id: "links",
    heading: "Links",
    className: "max-sm:hidden",
    cell: (entry) => linksCell(h, entry),
  },
  {
    id: "status",
    heading: "Status",
    sortKey: "status",
    cell: (entry) => statusCell(h, model, entry),
  },
  {
    id: "score",
    heading: "Score",
    sortKey: "score",
    isDescendingFirst: true,
    align: "end",
    cell: (entry) => numberCell(h, model, entry, "score"),
  },
  {
    id: "volumes",
    heading: "Volumes",
    sortKey: "volumes",
    isDescendingFirst: true,
    align: "end",
    className: "max-sm:hidden",
    cell: (entry) => numberCell(h, model, entry, "volumes"),
  },
  {
    id: "progress",
    heading: "Progress",
    sortKey: "progress",
    isDescendingFirst: true,
    className: "max-sm:hidden",
    cell: (entry) => progressCell(h, entry),
  },
];

const emptyText = (model: RegistryModel) => {
  if (!model.isLoaded) {
    return "Loading the registry…";
  }
  return model.entries.length === 0 ? "The registry is empty." : "No entries match these filters.";
};

const tableView = (h: H, model: RegistryModel) =>
  Ledger(h, {
    label: "Registry",
    columns: columns(h, model),
    rows: derive(model).pageRows,
    rowId: (entry) => entry.id,
    sort: model.sort,
    sortTo: { message: (sort) => Message.ChangedSort({ sort }) },
    empty: emptyText(model),
    rowClass: (entry) => (isKept(model, entry) ? "bg-surface/70" : undefined),
  });

const pagerView = (h: H, model: RegistryModel) => {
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
        .attr("aria-label", "Entries per page")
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

/** Picks a value, or drops it when it is picked already. */
const toggled = (
  filters: ReadonlyArray<AppliedFilter>,
  key: AppliedFilter["key"],
  value: string,
): ReadonlyArray<AppliedFilter> =>
  filters.some((filter) => filter.key === key && filter.value === value)
    ? filters.filter((filter) => !(filter.key === key && filter.value === value))
    : [...filters, { key, value }];

const without = (list: ReadonlyArray<string>, item: string) =>
  list.filter((entry) => entry !== item);

const withoutKey = (record: Readonly<Record<string, string>>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));

/** What a saved field now holds, for its toast. */
const savedText = (field: string, state: ListState, name: string) => {
  if (field === "status") {
    return `${name} is now ${statusNames[state.status ?? "unset"]}`;
  }
  const value = field === "score" ? state.score : state.volumeProgress;
  return value === undefined
    ? `Cleared the ${field} of ${name}`
    : `${name}: ${field} ${String(value)}`;
};

export const RegistryPage = Html.component({
  name: "RegistryPage",
  props: Schema.Struct({}),
  model: RegistryModel,
  message: RegistryMessage,
  events: RegistryEvents,
  // Back and forward bring the filters back and load the registry again, which the entry page
  // may have changed; work that was running is gone.
  restore: (model) => ({
    ...model,
    isLoading: true,
    saving: [],
    drafts: {},
    invalid: [],
    cover: null,
  }),
})
  .make({
    init: ($) =>
      $.set({
        entries: [],
        isLoaded: false,
        isLoading: true,
        error: null,
        text: "",
        filters: [],
        sort: null,
        page: 0,
        perPage: 50,
        kept: [],
        saving: [],
        drafts: {},
        invalid: [],
        covers: {},
        cover: null,
      }).run(LoadRegistry.make({}), LoadCovers.make({})),
    update: {
      GotRegistry: ($, { entries }) =>
        $.evolve({ entries, isLoaded: true, isLoading: false, error: null }),
      FailedLoad: ($, { error }) => $.evolve({ isLoaded: true, isLoading: false, error }),
      GotCovers: ($, { covers }) => $.evolve({ covers }),
      ClickedReload: ($) =>
        $.model.isLoading ? $.model : $.evolve({ isLoading: true }).run(LoadRegistry.make({})),
      PickedStatus: ($, { id, value }) => {
        const status = Schema.decodeUnknownOption(StatusChoice)(value);
        const entry = $.model.entries.find((item) => item.id === id);
        const key = cellKey(id, "status");
        if (
          Option.isNone(status) ||
          entry === undefined ||
          $.model.saving.includes(key) ||
          statusOf(entry) === status.value
        ) {
          return $.model;
        }
        return $.evolve({ saving: [...$.model.saving, key] }).run(
          SaveState.make({
            input: { entryId: id, status: status.value === "unset" ? null : status.value },
            field: "status",
          }),
        );
      },
      TypedCell: ($, { id, field, value }) => {
        const key = cellKey(id, field);
        return $.evolve({
          drafts: { ...$.model.drafts, [key]: value },
          invalid: without($.model.invalid, key),
        });
      },
      CommittedCell: ($, { id, field }) => {
        const key = cellKey(id, field);
        const draft = $.model.drafts[key];
        const entry = $.model.entries.find((item) => item.id === id);
        if (draft === undefined || entry === undefined || $.model.saving.includes(key)) {
          return $.model;
        }
        const parsed = parseCell(field, draft);
        if ("error" in parsed) {
          return $.evolve({
            invalid: $.model.invalid.includes(key) ? $.model.invalid : [...$.model.invalid, key],
          }).send(
            ToastProvider,
            toast(`registry-${key}`, "error", `${fieldNames[field]} not saved`, parsed.error),
          );
        }
        if (parsed.value === (storedNumber(entry, field) ?? null)) {
          return $.evolve({ drafts: withoutKey($.model.drafts, key) });
        }
        return $.evolve({ saving: [...$.model.saving, key] }).run(
          SaveState.make({
            input:
              field === "score"
                ? { entryId: id, score: parsed.value }
                : { entryId: id, volumeProgress: parsed.value },
            field,
          }),
        );
      },
      RevertedCell: ($, { id, field }) => {
        const key = cellKey(id, field);
        return $.evolve({
          drafts: withoutKey($.model.drafts, key),
          invalid: without($.model.invalid, key),
        });
      },
      SavedState: ($, { id, field, state }) => {
        const key = cellKey(id, field);
        const entry = $.model.entries.find((item) => item.id === id);
        return $.evolve({
          entries: $.model.entries.map((item) => (item.id === id ? { ...item, state } : item)),
          saving: without($.model.saving, key),
          drafts: withoutKey($.model.drafts, key),
          kept: $.model.kept.includes(id) ? $.model.kept : [...$.model.kept, id],
        }).send(
          ToastProvider,
          toast(`registry-${key}`, "success", savedText(field, state, nameOf(entry, id))),
        );
      },
      FailedSave: ($, { id, field, error }) => {
        const key = cellKey(id, field);
        return $.evolve({ saving: without($.model.saving, key) }).send(
          ToastProvider,
          toast(`registry-${key}`, "error", `Could not save the ${field}`, error),
        );
      },
      // A condition typed and ended with a space is picked once it names one option.
      ChangedText: ($, { text }) => {
        const typed = typedCondition(text);
        if (typed !== undefined) {
          return $.evolve({
            text: typed.text,
            ...changedFilters(toggled($.model.filters, typed.key, typed.value)),
          });
        }
        return searchText(text) === searchText($.model.text)
          ? $.evolve({ text })
          : $.evolve({ text, kept: [], page: 0 });
      },
      RemovedFilter: ($, { key }) =>
        $.evolve(
          changedFilters(
            $.model.filters.filter((filter) => `${filter.key}:${filter.value}` !== key),
          ),
        ),
      PickedCondition: ($, { key, value, text }) => {
        const parsed = Schema.decodeUnknownOption(FilterKey)(key);
        return Option.isNone(parsed)
          ? $.model
          : $.evolve({ text, ...changedFilters(toggled($.model.filters, parsed.value, value)) });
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
      ClickedOpenNavigation: ($) => $.emit(RegistryEvents.RequestedNavigation()),
    },
    subscriptions: ({ model }) => [
      // A cover left under the pointer goes once the page moves under it.
      model.cover !== null && HtmlSubscription.onWindow("scroll", Message.LeftTitle()),
      model.cover !== null && HtmlSubscription.onWindow("resize", Message.LeftTitle()),
    ],
    view: (h, model) =>
      frame(h, {
        title,
        onOpenNavigation: Message.ClickedOpenNavigation(),
        search: searchView(h, model),
        content: h.div.class("grid gap-card").children(
          model.error !== null && errorView(h, model.error),
          toolbarView(h, model),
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
      Layer.mergeAll(LoadRegistry.layer, SaveState.layer).pipe(
        Layer.provideMerge(AdminClient.layer),
      ),
    ),
  );
