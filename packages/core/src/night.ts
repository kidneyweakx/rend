// 宵夜模式 — 23:00 to 04:00 Taipei time, the feed serves food and nothing else.
//
// The server decides, not the device: a phone with its clock set to noon should
// not be able to opt out of night mode, and everyone in the app should be in the
// same mode at the same moment. The client still computes it locally to render
// the banner before the first response lands (`isNightSnackTime(new Date())`),
// but the feed contents always come from the server's answer.

export const NIGHT_SNACK_TIMEZONE = 'Asia/Taipei';
export const NIGHT_SNACK_START_HOUR = 23;
/** Exclusive — 04:00 is already morning. */
export const NIGHT_SNACK_END_HOUR = 4;

export type FeedMode = 'normal' | 'night_snack';

const hourFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = hourFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false });
    hourFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Wall-clock hour (0–23) in the given zone. Falls back to UTC if Intl rejects the zone. */
export function hourInZone(at: Date, timeZone: string = NIGHT_SNACK_TIMEZONE): number {
  try {
    const parsed = Number.parseInt(formatterFor(timeZone).format(at), 10);
    // `hour12: false` yields 24 for midnight in some ICU versions.
    return Number.isNaN(parsed) ? at.getUTCHours() : parsed % 24;
  } catch {
    return at.getUTCHours();
  }
}

export function isNightSnackTime(at: Date, timeZone: string = NIGHT_SNACK_TIMEZONE): boolean {
  const hour = hourInZone(at, timeZone);
  return hour >= NIGHT_SNACK_START_HOUR || hour < NIGHT_SNACK_END_HOUR;
}

export function feedModeAt(at: Date, timeZone: string = NIGHT_SNACK_TIMEZONE): FeedMode {
  return isNightSnackTime(at, timeZone) ? 'night_snack' : 'normal';
}

/** Milliseconds until night mode ends — used for the 「還有 x 小時」 line. */
export function msUntilNightSnackEnds(at: Date, timeZone: string = NIGHT_SNACK_TIMEZONE): number {
  if (!isNightSnackTime(at, timeZone)) return 0;
  const hour = hourInZone(at, timeZone);
  const hoursLeft = hour >= NIGHT_SNACK_START_HOUR
    ? 24 - hour + NIGHT_SNACK_END_HOUR
    : NIGHT_SNACK_END_HOUR - hour;
  const minutesIntoHour = at.getUTCMinutes();
  return hoursLeft * 3_600_000 - minutesIntoHour * 60_000;
}
