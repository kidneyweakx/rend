// Quiet hours for OS info alerts (§15.3).
//
// 「OS alerts 預設 quiet hours 為裝置當地 23:00–08:00，使用者可調整或關閉；quiet
// hours 內仍可更新 Info Inbox，但不顯示 OS alert。此設定只存在 Client」.
//
// Device-local on purpose. The server's wake windows are Taipei time because
// the server has to pick *some* clock; whether a wake becomes a visible alert is
// decided here, by this phone's clock, so a device abroad is not woken up at
// Taipei noon = its 4 a.m. with something to read.
//
// Whole hours: nobody's bedtime needs minute precision to be respected, and a
// stepper over 24 values is a control that fits in a row.

import * as v from "valibot";

const HourSchema = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23));

export const QuietHoursSchema = v.object({
  enabled: v.boolean(),
  /** Quiet from this hour (inclusive)… */
  startHour: HourSchema,
  /** …until this hour (exclusive). Earlier than `startHour` = across midnight. */
  endHour: HourSchema,
});

export type QuietHours = v.InferOutput<typeof QuietHoursSchema>;

export const DEFAULT_QUIET_HOURS: QuietHours = Object.freeze({
  enabled: true,
  startHour: 23,
  endHour: 8,
});

/**
 * Is `at` inside quiet hours, on the device's own clock?
 *
 * `startHour === endHour` is an empty window, not a whole day: the stepper can
 * pass through it on the way somewhere else, and silencing everything for one
 * tap would be a surprise. Turning alerts off entirely is the toggle's job.
 */
export function isWithinQuietHours(quietHours: QuietHours, at: Date): boolean {
  if (!quietHours.enabled) return false;
  const { startHour, endHour } = quietHours;
  if (startHour === endHour) return false;
  const minutes = at.getHours() * 60 + at.getMinutes();
  const start = startHour * 60;
  const end = endHour * 60;
  // Same day (e.g. 13–15) or across midnight (e.g. 23–08).
  return start < end
    ? minutes >= start && minutes < end
    : minutes >= start || minutes < end;
}

/** One step of the stepper, wrapping around the clock. */
export function stepHour(hour: number, delta: 1 | -1): number {
  return (((hour + delta) % 24) + 24) % 24;
}
