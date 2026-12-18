import { expect, test } from "vitest";

import { readingStats } from "../src/lib/reading";

test("reads fall in the weekday, hour and Monday week of the time zone, across a DST change", () => {
  const at = (iso: string) => Date.parse(iso);
  const stats = readingStats(
    {
      reads: [
        // Sunday 00:30 in Madrid, still summer time (UTC+2).
        at("2026-10-24T22:30:00Z"),
        // Monday 00:30 in Madrid, winter time (UTC+1): the next week, though UTC says Sunday.
        at("2026-10-25T23:30:00Z"),
        at("2026-10-26T09:00:00Z"),
        at("2026-10-26T09:30:00Z"),
        at("2026-11-09T10:00:00Z"),
        at("2026-11-09T10:20:00Z"),
      ],
      bulkMarks: [{ at: at("2026-10-25T10:00:00Z"), count: 6 }],
      topTitles: [],
    },
    "Europe/Madrid",
  );
  const count = (weekday: string, hour: number) =>
    stats.cells.find((cell) => cell.weekday === weekday && cell.hour === hour)?.count;

  expect(stats.cells).toHaveLength(168);
  expect(count("Sun", 0)).toBe(1);
  expect(count("Sun", 23)).toBe(0);
  expect(count("Mon", 0)).toBe(1);
  expect(count("Mon", 10)).toBe(2);
  expect(count("Mon", 11)).toBe(2);
  // The week with no reads stays in, at zero.
  expect(stats.weeks).toEqual([
    { week: "2026-10-19", read: 1, bulk: 6 },
    { week: "2026-10-26", read: 3, bulk: 0 },
    { week: "2026-11-02", read: 0, bulk: 0 },
    { week: "2026-11-09", read: 2, bulk: 0 },
  ]);
  // Days read: Oct 25 (1), Oct 26 (3), Nov 9 (2).
  expect(stats).toMatchObject({
    reads: 6,
    bulk: 6,
    activeDays: 3,
    medianPerDay: 2,
    since: "2026-10-25",
  });
});

test("nothing read gives empty weeks and no start", () => {
  const stats = readingStats({ reads: [], bulkMarks: [], topTitles: [] }, "Europe/Madrid");

  expect(stats.weeks).toEqual([]);
  expect(stats.since).toBeUndefined();
  expect(stats.cells.every((cell) => cell.count === 0)).toBe(true);
});
