import type { ReadingTelemetry } from "@manifold/contract";
import { DateTime } from "effect";

/**
 * The Reading page's numbers, in one time zone (the browser's unless a test names one): reads by
 * weekday and hour, chapters per week from Monday, and the days with any reading.
 */

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const weekdayNames: Record<Weekday, string> = {
  Mon: "Monday",
  Tue: "Tuesday",
  Wed: "Wednesday",
  Thu: "Thursday",
  Fri: "Friday",
  Sat: "Saturday",
  Sun: "Sunday",
};

const isWeekday = (value: string): value is Weekday => WEEKDAYS.some((day) => day === value);

export type HourCell = Readonly<{ weekday: Weekday; hour: number; count: number }>;
export type Week = Readonly<{ week: string; read: number; bulk: number }>;

export type ReadingStats = Readonly<{
  /** Every weekday and hour, empty ones included, Monday 0:00 first. */
  cells: ReadonlyArray<HourCell>;
  /** Every week from the first read's to the last's, Monday dates as YYYY-MM-DD. */
  weeks: ReadonlyArray<Week>;
  reads: number;
  bulk: number;
  activeDays: number;
  medianPerDay: number;
  /** The day of the first read, YYYY-MM-DD; undefined when nothing was read. */
  since: string | undefined;
}>;

type Moment = Readonly<{ weekday: Weekday; hour: number; day: string; week: string }>;

const isoDay = (utc: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(utc));

const momentsIn = (timeZone: string | undefined) => {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  return (at: number): Moment => {
    const parts = format.formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((item) => item.type === type)?.value ?? "";
    const weekday = part("weekday");
    const day = Date.UTC(Number(part("year")), Number(part("month")) - 1, Number(part("day")));
    const index = isWeekday(weekday) ? WEEKDAYS.indexOf(weekday) : 0;
    return {
      weekday: isWeekday(weekday) ? weekday : "Mon",
      hour: Number(part("hour")),
      day: isoDay(day),
      week: isoDay(day - index * 86_400_000),
    };
  };
};

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) {
    return 0;
  }
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

export function readingStats(telemetry: ReadingTelemetry, timeZone?: string): ReadingStats {
  const momentOf = momentsIn(timeZone);
  const cells = new Map<string, number>();
  const days = new Map<string, number>();
  const reads = new Map<string, number>();
  const bulk = new Map<string, number>();
  const bump = (map: Map<string, number>, key: string, by = 1) =>
    map.set(key, (map.get(key) ?? 0) + by);

  for (const at of telemetry.reads) {
    const moment = momentOf(at);
    bump(cells, `${moment.weekday} ${moment.hour}`);
    bump(days, moment.day);
    bump(reads, moment.week);
  }

  for (const mark of telemetry.bulkMarks) {
    bump(bulk, momentOf(mark.at).week, mark.count);
  }

  const marked = [...reads.keys(), ...bulk.keys()].toSorted();
  const first = marked[0];
  const last = marked.at(-1);
  const weeks: Array<Week> = [];

  if (first !== undefined && last !== undefined) {
    for (let at = Date.parse(first); isoDay(at) <= last; at += 7 * 86_400_000) {
      const week = isoDay(at);
      weeks.push({ week, read: reads.get(week) ?? 0, bulk: bulk.get(week) ?? 0 });
    }
  }

  return {
    cells: WEEKDAYS.flatMap((weekday) =>
      Array.from({ length: 24 }, (_, hour) => ({
        weekday,
        hour,
        count: cells.get(`${weekday} ${hour}`) ?? 0,
      })),
    ),
    weeks,
    reads: telemetry.reads.length,
    bulk: telemetry.bulkMarks.reduce((sum, mark) => sum + mark.count, 0),
    activeDays: days.size,
    medianPerDay: median([...days.values()]),
    since: [...days.keys()].toSorted()[0],
  };
}
