import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { barY, cell, defineChart } from "@tanstack/charts";
import type { ChartHost, ChartHostOptions, ChartValue } from "@tanstack/charts";
import { mountChart } from "@tanstack/charts/dom";
import { pie, polar, radialArc } from "@tanstack/charts/polar";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scaleOrdinal } from "@tanstack/charts/scales/ordinal";
import { tooltip } from "@tanstack/charts/tooltip";
import { DateTime, Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { Reading } from "../api";
import { AdminClient, errorText } from "../client";
import { frame } from "../frame";
import { icon } from "../icon";
import { WEEKDAYS, readingStats, weekdayNames } from "../lib/reading";
import type { HourCell, ReadingStats, Week } from "../lib/reading";
import { REGISTRY_STATUSES, statusNames } from "../lib/registry-filters";
import { pageTitles } from "../navigation";
import { AdminRoute } from "../routes";

import { buttonClass } from "./parts";

/**
 * Reading: when chapters were read, by weekday and hour and by week, the library by list status,
 * and the most-read titles. Bulk marks, titles marked read in one go, are left out of the times
 * and only added to the weekly chart on request. Times are in the browser's time zone.
 */

const title = pageTitles.Reading;

// SCHEMAS

export const ReadingModel = Schema.Struct({
  reading: Schema.NullOr(Reading),
  error: Schema.NullOr(Schema.String),
  isLoading: Schema.Boolean,
  showBulk: Schema.Boolean,
});
export type ReadingModel = typeof ReadingModel.Type;

export const ReadingMessage = UiSchema.TaggedEnum({
  GotReading: { reading: Reading },
  FailedLoad: { error: Schema.String },
  ClickedReload: {},
  PickedBulk: { showBulk: Schema.Boolean },
  ClickedOpenNavigation: {},
});
export type ReadingMessage = typeof ReadingMessage.Type;
const Message = ReadingMessage;

/** The sidebar lives in the root, which opens its phone drawer. */
export const ReadingEvents = UiSchema.TaggedEnum({ RequestedNavigation: {} });

// COMMANDS

class LoadReading extends Command.Service<LoadReading>()("admin/reading/LoadReading", {
  success: ReadingMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AdminClient;
      return () =>
        client.registry.reading().pipe(
          Effect.map((reading) => Message.GotReading({ reading })),
          Effect.catch((error) => Effect.succeed(Message.FailedLoad({ error: errorText(error) }))),
        );
    }),
  );
}

// CHARTS

const count = (value: number) => value.toLocaleString("en");

const chapters = (value: number) => `${count(value)} ${value === 1 ? "chapter" : "chapters"}`;

const shortDate = (day: string) =>
  DateTime.formatUtc(DateTime.makeUnsafe(`${day}T12:00:00Z`), {
    month: "short",
    day: "numeric",
    locale: "en",
  });

/** The chart a mount drew, once its first args arrive. */
type Drawn<D, X extends ChartValue, Y extends ChartValue> = {
  host: ChartHost<D, X, Y> | undefined;
};

/**
 * Draws a chart in the mount's node from each args the view publishes, and takes it down when
 * the node goes. The first published args are the ones the element started with.
 */
const drawChart = <A, D, X extends ChartValue, Y extends ChartValue>(
  node: HTMLElement,
  changes: Stream.Stream<A>,
  optionsOf: (args: A) => ChartHostOptions<D, X, Y>,
) =>
  Effect.suspend(() => {
    const drawn: Drawn<D, X, Y> = { host: undefined };
    return Stream.runForEach(changes, (args) =>
      Effect.sync(() => {
        const options = optionsOf(args);
        if (drawn.host === undefined) {
          drawn.host = mountChart(node, options);
        } else {
          drawn.host.update(options);
        }
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => drawn.host?.destroy())), Effect.as(Component.noop));
  });

/** Axis labels at the size of the page's smallest text. */
const tickLabels = { fontSize: 11 };

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour));

/** Shades from empty to the busiest hour. */
const HEAT_LEVELS = ["0", "1", "2", "3", "4"];
const heatColors = [
  "color-mix(in oklab, var(--foreground) 7%, var(--surface))",
  "color-mix(in oklab, var(--primary) 28%, var(--surface))",
  "color-mix(in oklab, var(--primary) 52%, var(--surface))",
  "color-mix(in oklab, var(--primary) 76%, var(--surface))",
  "var(--primary)",
];

const heatLevel = (value: number, busiest: number) =>
  value === 0 ? "0" : String(Math.min(4, Math.ceil((value / busiest) * 4)));

const HourCellArgs = Schema.Struct({
  weekday: Schema.Literals(WEEKDAYS),
  hour: Schema.Finite,
  count: Schema.Finite,
});

const heatmapOptions = ({ cells }: { readonly cells: ReadonlyArray<HourCell> }) => {
  const busiest = Math.max(1, ...cells.map((item) => item.count));
  return {
    ariaLabel: "Chapters read by weekday and hour",
    height: 230,
    definition: defineChart(
      {
        marks: [
          cell(cells, {
            x: (item) => String(item.hour),
            y: "weekday",
            color: (item) => heatLevel(item.count, busiest),
            key: (item) => `${item.weekday}-${item.hour}`,
            inset: 1,
            radius: 2,
          }),
        ],
        scales: {
          x: {
            scale: scaleBand().domain(HOURS),
            axis: {
              ticks: { values: HOURS.filter((_, hour) => hour % 3 === 0), line: false },
              tickLabels,
            },
          },
          y: { scale: scaleBand().domain(WEEKDAYS), axis: { ticks: { line: false }, tickLabels } },
        },
        color: { scale: scaleOrdinal<string, string>().domain(HEAT_LEVELS).range(heatColors) },
      },
      {
        tooltip: {
          use: tooltip,
          format: ({ datum }) =>
            `${weekdayNames[datum.weekday]}, ${datum.hour}:00 to ${datum.hour + 1}:00: ${chapters(datum.count)}`,
        },
      },
    ),
  };
};

const DrawHeatmap = Mount.make(
  "DrawReadingHeatmap",
  { args: { cells: Schema.Array(HourCellArgs) } },
  (node: HTMLElement, _args, changes) => drawChart(node, changes, heatmapOptions),
);

const WeekArgs = Schema.Struct({ week: Schema.String, read: Schema.Finite, bulk: Schema.Finite });

const KINDS = ["Read", "Marked in bulk"];

const weeksOptions = ({
  weeks,
  showBulk,
}: {
  readonly weeks: ReadonlyArray<Week>;
  readonly showBulk: boolean;
}) => {
  const rows = weeks.flatMap((week) => [
    { week: week.week, kind: "Read", count: week.read },
    ...(showBulk ? [{ week: week.week, kind: "Marked in bulk", count: week.bulk }] : []),
  ]);
  return {
    ariaLabel: showBulk ? "Chapters read and marked in bulk per week" : "Chapters read per week",
    height: 200,
    definition: defineChart(
      {
        marks: [
          barY(rows, {
            x: "week",
            y: "count",
            color: "kind",
            key: (row) => `${row.week}-${row.kind}`,
            radius: { end: 2 },
          }),
        ],
        scales: {
          x: {
            scale: scaleBand()
              .domain(weeks.map((week) => week.week))
              .padding(0.25),
            axis: {
              ticks: { format: shortDate, line: false },
              tickLabels: { ...tickLabels, thin: { minGap: 10 } },
            },
          },
          y: {
            scale: scaleLinear,
            nice: true,
            grid: true,
            axis: { ticks: { format: (value: number) => count(value), line: false }, tickLabels },
          },
        },
        color: {
          scale: scaleOrdinal<string, string>()
            .domain(KINDS)
            .range([
              "var(--primary)",
              "color-mix(in oklab, var(--foreground) 20%, var(--surface))",
            ]),
        },
      },
      {
        tooltip: {
          use: tooltip,
          format: ({ datum }) =>
            `Week of ${shortDate(datum.week)}: ${chapters(datum.count)} ${datum.kind === "Read" ? "read" : "marked in bulk"}`,
        },
      },
    ),
  };
};

const DrawWeeks = Mount.make(
  "DrawReadingWeeks",
  { args: { weeks: Schema.Array(WeekArgs), showBulk: Schema.Boolean } },
  (node: HTMLElement, _args, changes) => drawChart(node, changes, weeksOptions),
);

/** The list statuses in the order the donut and its legend show them. */
const STATUS_ORDER = [...REGISTRY_STATUSES, "unset"] as const;
type DonutStatus = (typeof STATUS_ORDER)[number];

/** The status pills' colours. */
const statusColors: Record<DonutStatus, string> = {
  reading: "#60a5fa",
  re_reading: "#c084fc",
  on_hold: "#fb923c",
  plan_to_read: "color-mix(in oklab, var(--foreground) 35%, var(--surface))",
  dropped: "#f87171",
  completed: "#4ade80",
  unset: "color-mix(in oklab, var(--foreground) 15%, var(--surface))",
};

const SliceArgs = Schema.Struct({ status: Schema.Literals(STATUS_ORDER), count: Schema.Finite });
type Slice = typeof SliceArgs.Type;

const statusesOptions = ({ slices }: { readonly slices: ReadonlyArray<Slice> }) => {
  const total = slices.reduce((sum, slice) => sum + slice.count, 0);
  return {
    ariaLabel: "Active entries by list status",
    height: 168,
    definition: defineChart(
      {
        marks: [
          polar({
            inset: 4,
            marks: [
              radialArc(pie(slices, { value: "count" }), {
                innerRadius: ({ radius }) => radius * 0.62,
                key: "status",
                fill: (slice) => statusColors[slice.status],
                stroke: "var(--surface)",
                strokeWidth: 1.5,
              }),
            ],
            scales: { angle: null, radius: null },
          }),
        ],
        scales: { x: null, y: null },
      },
      {
        tooltip: {
          use: tooltip,
          format: ({ datum }) =>
            `${statusNames[datum.status]}: ${count(datum.value)} (${Math.round((datum.value / total) * 100)}%)`,
        },
      },
    ),
  };
};

const DrawStatuses = Mount.make(
  "DrawReadingStatuses",
  { args: { slices: Schema.Array(SliceArgs) } },
  (node: HTMLElement, _args, changes) => drawChart(node, changes, statusesOptions),
);

// VIEW

type H = Html.H<ReadingMessage>;

const cardClass = "grid gap-card rounded-xl bg-surface p-card text-[0.8125rem] inset-shadow-lit";

const card = (
  h: H,
  heading: string,
  note: string | undefined,
  ...children: Array<View.Input<ReadingMessage>>
) =>
  h.section
    .attr("aria-label", heading)
    .class(cardClass)
    .children(
      h.h2
        .class("m-0 flex flex-wrap items-baseline gap-x-2 text-sm font-semibold tracking-tight")
        .children(
          heading,
          note !== undefined &&
            h.small.class("text-xs font-normal text-muted-foreground").children(note),
        ),
      ...children,
    );

/** A chart's box: the chart mutes its own axis text, from the page's colour and font. */
const chartClass = "min-w-0 text-xs text-foreground";

const leadView = (h: H, stats: ReadingStats) =>
  h.p
    .class("m-0 max-w-[70ch] text-[0.8125rem] text-pretty text-muted-foreground")
    .children(
      h.strong.class("font-medium text-foreground").children(`${chapters(stats.reads)} read`),
      stats.since === undefined
        ? "."
        : ` on ${count(stats.activeDays)} ${stats.activeDays === 1 ? "day" : "days"} since ${shortDate(stats.since)}, a median of ${count(stats.medianPerDay)} a day.`,
      stats.bulk > 0 &&
        ` ${count(stats.bulk)} more were marked read in bulk, four or more of one title a minute apart, and are left out.`,
    );

const weeksView = (h: H, model: ReadingModel, stats: ReadingStats) => {
  const segment = (label: string, showBulk: boolean) =>
    h.button
      .attrs({ type: "button", "aria-pressed": model.showBulk === showBulk ? "true" : "false" })
      .on("click", Message.PickedBulk({ showBulk }))
      .class("ui-segment")
      .children(label);
  return card(
    h,
    "Chapters per week",
    "Weeks start on Monday",
    h.div
      .attr("role", "group")
      .attr("aria-label", "Bulk marks")
      .class("flex gap-1 justify-self-start rounded-lg bg-background p-0.5")
      .children(segment("Reading only", false), segment("With bulk marks", true)),
    h.div.class(chartClass).onMount(DrawWeeks({ weeks: stats.weeks, showBulk: model.showBulk })),
  );
};

const statusesView = (h: H, statuses: Readonly<Record<string, number>>) => {
  const slices = STATUS_ORDER.flatMap((status) => {
    const value = statuses[status] ?? 0;
    return value === 0 ? [] : [{ status, count: value }];
  });
  const total = slices.reduce((sum, slice) => sum + slice.count, 0);
  return card(
    h,
    "Library by status",
    `${count(total)} active entries`,
    h.div
      .class("grid items-center gap-card sm:grid-cols-[10.5rem_minmax(0,1fr)]")
      .children(
        h.div.class(chartClass).onMount(DrawStatuses({ slices })),
        h.ul
          .class("m-0 grid list-none gap-1.5 p-0")
          .children(
            slices.map((slice) =>
              h.li
                .class("grid grid-cols-[0.625rem_minmax(0,1fr)_auto_3rem] items-center gap-2")
                .children(
                  h.span
                    .attr("aria-hidden", "true")
                    .class("size-2.5 rounded-full")
                    .style({ background: statusColors[slice.status] }),
                  h.span.class("truncate").children(statusNames[slice.status]),
                  h.span.class("text-right tabular-nums").children(count(slice.count)),
                  h.span
                    .class("text-right text-muted-foreground tabular-nums")
                    .children(`${Math.round((slice.count / total) * 100)}%`),
                ),
            ),
          ),
      ),
  );
};

const topView = (h: H, reading: Reading) => {
  const { topTitles } = reading.telemetry;
  const most = topTitles[0]?.count ?? 1;
  return card(
    h,
    "Most read",
    "Chapter by chapter, without bulk marks",
    topTitles.length === 0
      ? h.p.class("m-0 text-muted-foreground").children("Nothing read yet.")
      : h.ol.class("m-0 grid list-none gap-2 p-0").children(
          topTitles.map((item) =>
            h.li.class("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1").children(
              h.a
                .attrs({
                  href: AdminRoute.RegistryEntry.href({ params: { id: item.entryId } }),
                  title: item.title,
                })
                .class(
                  "truncate font-medium text-inherit no-underline decoration-dotted underline-offset-4 hover:underline",
                )
                .children(item.title),
              h.span.class("text-muted-foreground tabular-nums").children(count(item.count)),
              h.div
                .class("col-span-2 h-1.5 overflow-hidden rounded-full bg-foreground/10")
                .children(
                  h.div
                    .class("h-full rounded-full bg-primary")
                    .style({ width: `${(item.count / most) * 100}%` }),
                ),
            ),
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
      h.strong.class("font-semibold text-destructive").children("Loading the reading failed"),
      h.span.class("min-w-0").children(error),
    );

const contentView = (h: H, model: ReadingModel) => {
  const { reading } = model;
  const stats = reading === null ? undefined : readingStats(reading.telemetry);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return h.div.class("grid max-w-4xl gap-card").children(
    model.error !== null && errorView(h, model.error),
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
      stats === undefined
        ? h.p
            .class("m-0 min-w-56 flex-1 text-[0.8125rem] text-muted-foreground")
            .children(model.error === null ? "Loading the reading…" : "")
        : h.div.class("min-w-56 flex-1").children(leadView(h, stats)),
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
    reading !== null &&
      stats !== undefined && [
        card(
          h,
          "When you read",
          `Hours in ${timeZone}`,
          h.div.class(chartClass).onMount(DrawHeatmap({ cells: stats.cells })),
        ),
        weeksView(h, model, stats),
        h.div
          .class("grid gap-card lg:grid-cols-2")
          .children(statusesView(h, reading.statuses), topView(h, reading)),
      ],
  );
};

// COMPONENT

export const ReadingPage = Html.component({
  name: "ReadingPage",
  props: Schema.Struct({}),
  model: ReadingModel,
  message: ReadingMessage,
  events: ReadingEvents,
  // Back and forward read it again: reads arrive on their own.
  restore: false,
})
  .make({
    init: ($) =>
      $.set({ reading: null, error: null, isLoading: true, showBulk: false }).run(
        LoadReading.make({}),
      ),
    update: {
      GotReading: ($, { reading }) => $.evolve({ reading, isLoading: false, error: null }),
      FailedLoad: ($, { error }) => $.evolve({ isLoading: false, error }),
      ClickedReload: ($) =>
        $.model.isLoading ? $.model : $.evolve({ isLoading: true }).run(LoadReading.make({})),
      PickedBulk: ($, { showBulk }) => $.evolve({ showBulk }),
      ClickedOpenNavigation: ($) => $.emit(ReadingEvents.RequestedNavigation()),
    },
    view: (h, model) =>
      frame(h, {
        title,
        onOpenNavigation: Message.ClickedOpenNavigation(),
        content: contentView(h, model),
      }),
  })
  .pipe(Component.provide(LoadReading.layer.pipe(Layer.provideMerge(AdminClient.layer))));
