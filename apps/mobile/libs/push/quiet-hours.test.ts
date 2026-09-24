// §15.3 quiet hours: device-local, adjustable, across midnight, and off.

import { describe, expect, test } from "bun:test";
import {
  DEFAULT_QUIET_HOURS,
  isWithinQuietHours,
  stepHour,
  type QuietHours,
} from "./quiet-hours";

/** A local-time Date — quiet hours read the device clock, not UTC. */
function at(hour: number, minute = 0): Date {
  return new Date(2026, 8, 24, hour, minute, 0, 0);
}

describe("isWithinQuietHours", () => {
  test("defaults to 23:00–08:00, on", () => {
    expect(DEFAULT_QUIET_HOURS).toEqual({ enabled: true, startHour: 23, endHour: 8 });
  });

  test("across midnight: 23:00 through 07:59 is quiet, 08:00 is not", () => {
    const quiet = DEFAULT_QUIET_HOURS;
    expect(isWithinQuietHours(quiet, at(22, 59))).toBe(false);
    expect(isWithinQuietHours(quiet, at(23, 0))).toBe(true);
    expect(isWithinQuietHours(quiet, at(0, 0))).toBe(true);
    expect(isWithinQuietHours(quiet, at(3, 30))).toBe(true);
    expect(isWithinQuietHours(quiet, at(7, 59))).toBe(true);
    expect(isWithinQuietHours(quiet, at(8, 0))).toBe(false);
    // The server's two wake windows (Taipei noon and evening) are outside the
    // default on a Taiwan phone — alerts can actually show.
    expect(isWithinQuietHours(quiet, at(12, 15))).toBe(false);
    expect(isWithinQuietHours(quiet, at(19, 15))).toBe(false);
  });

  test("a same-day window", () => {
    const nap: QuietHours = { enabled: true, startHour: 13, endHour: 15 };
    expect(isWithinQuietHours(nap, at(12, 59))).toBe(false);
    expect(isWithinQuietHours(nap, at(13, 0))).toBe(true);
    expect(isWithinQuietHours(nap, at(14, 59))).toBe(true);
    expect(isWithinQuietHours(nap, at(15, 0))).toBe(false);
    expect(isWithinQuietHours(nap, at(2, 0))).toBe(false);
  });

  test("turned off: never quiet", () => {
    const off: QuietHours = { ...DEFAULT_QUIET_HOURS, enabled: false };
    for (const hour of [0, 3, 7, 12, 23]) {
      expect(isWithinQuietHours(off, at(hour))).toBe(false);
    }
  });

  test("start equal to end is an empty window, not a whole day", () => {
    const same: QuietHours = { enabled: true, startHour: 9, endHour: 9 };
    for (const hour of [0, 9, 12, 23]) {
      expect(isWithinQuietHours(same, at(hour))).toBe(false);
    }
  });
});

describe("stepHour", () => {
  test("wraps around the clock both ways", () => {
    expect(stepHour(23, 1)).toBe(0);
    expect(stepHour(0, -1)).toBe(23);
    expect(stepHour(8, 1)).toBe(9);
    expect(stepHour(8, -1)).toBe(7);
  });
});
