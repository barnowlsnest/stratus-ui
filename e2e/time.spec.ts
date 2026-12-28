import { expect, test } from "@playwright/test";
import { parseInstant, parseTime, parseDuration } from "../src/lib/time";

// No server or browser: how typed times are read.
const now = new Date(2026, 0, 15, 12, 30, 45, 678);

test("reads the formats of stratuscli find, in the local time zone", () => {
  const cases: [string, Date][] = [
    ["1h", new Date(now.getTime() - 3_600_000)],
    ["1h30m", new Date(now.getTime() - 5_400_000)],
    [" 45s ", new Date(now.getTime() - 45_000)],
    ["09:00", new Date(2026, 0, 15, 9)],
    ["09:00:05.25", new Date(2026, 0, 15, 9, 0, 5, 250)],
    ["2026-01-02", new Date(2026, 0, 2)],
    ["2026-01-02 09:00", new Date(2026, 0, 2, 9)],
    ["2026-01-02 09:00:05.123", new Date(2026, 0, 2, 9, 0, 5, 123)],
    ["2026-01-02T09:00:00Z", new Date(Date.UTC(2026, 0, 2, 9))],
    ["2026-01-02T09:00:00.123456789+02:00", new Date(Date.UTC(2026, 0, 2, 7, 0, 0, 123))],
  ];
  for (const [text, expected] of cases) expect(parseTime(text, now), text).toEqual(expected);
});

test("refuses anything else", () => {
  for (const text of ["", "yesterday", "10", "-1h", "24:00", "09:60", "2026-02-31", "2026-13-01", "2026-01-02T09:00:00", "2026-02-31T09:00:00Z"]) {
    expect(parseTime(text, now), text).toBeNull();
  }
  expect(parseInstant("2026-01-02 09:00")).toBeNull();
});

test("reads durations, and refuses what is not one", () => {
  expect(["30", "30s", "5m", "1h", "500ms", "0"].map(parseDuration)).toEqual([30_000, 30_000, 300_000, 3_600_000, 500, 0]);
  for (const bad of ["", "abc", "-1s", "1.5s", "1d"]) expect(parseDuration(bad), bad).toBeNull();
});
