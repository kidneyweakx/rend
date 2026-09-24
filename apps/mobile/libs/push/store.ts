// What this device remembers about OS info alerts (§13.1, §15.3).
//
// All of it lives in `xrend.prefs`, because every piece is either something the
// user declared (quiet hours) or bookkeeping that must survive 清掉快取 (the
// registration — losing it would leave the server waking a device that can no
// longer recognise its own generation, and every wake would be dropped).
//
//   push.registration.v1.<profileKey>  token + generation the server handed back
//   push.quietHours.v1.<profileKey>    quiet hours, device-local clock
//   push.permission.v1                 mirror of the OS permission, for frame 1
//   push.serverAbsent.v1               when the instance last 404'd /v1/push
//
// Registration and quiet hours are keyed by `localProfileKey`, so account A's
// generation can never validate a wake that arrives after B signed in, and B
// does not inherit A's bedtime. The permission mirror is not: the OS grants it
// to the app, not to an account.
//
// **None of this is ever sent.** The server receives a token and a boolean
// (`FORBIDDEN_PUSH_REQUEST_FIELDS` rejects quiet hours outright). Quiet hours in
// particular stay here — they are a routine, and §4.1 / §15.3 say the server
// does not get one.
//
// Takes the store rather than importing MMKV, like `cups/store.ts`, so it runs
// under `bun test`.

import * as v from "valibot";
import type { SyncKeyValueStore } from "../cups/store";
import { DEFAULT_QUIET_HOURS, QuietHoursSchema, type QuietHours } from "./quiet-hours";

export const PUSH_REGISTRATION_KEY_PREFIX = "push.registration.v1.";
export const PUSH_QUIET_HOURS_KEY_PREFIX = "push.quietHours.v1.";
export const PUSH_PERMISSION_KEY = "push.permission.v1";
export const PUSH_SERVER_ABSENT_KEY = "push.serverAbsent.v1";

/**
 * How long a 404 from `/v1/push` keeps the OS-alert switches hidden.
 *
 * Not forever: an operator can turn `PUSH_WAKE_ENABLED` on later, and a switch
 * that never comes back would make that invisible. Not zero either: a switch
 * that reappears every launch only to vanish again when flipped is a promise
 * the instance keeps breaking.
 */
export const PUSH_ABSENT_TTL_MS = 24 * 60 * 60 * 1000;

const PushRegistrationSchema = v.object({
  token: v.string(),
  generation: v.string(),
  wakeEnabled: v.boolean(),
  registeredAt: v.number(),
});

export type PushRegistration = v.InferOutput<typeof PushRegistrationSchema>;

/** The OS answer, as the app last saw it. `undetermined` = never asked. */
export type PushPermission = "granted" | "denied" | "undetermined";

export function pushRegistrationKey(profileKey: string): string {
  return `${PUSH_REGISTRATION_KEY_PREFIX}${profileKey}`;
}

export function quietHoursKey(profileKey: string): string {
  return `${PUSH_QUIET_HOURS_KEY_PREFIX}${profileKey}`;
}

export function readPushRegistrationSync(
  store: SyncKeyValueStore,
  profileKey: string,
): PushRegistration | null {
  return parse(PushRegistrationSchema, store.getString(pushRegistrationKey(profileKey)));
}

export function writePushRegistrationSync(
  store: SyncKeyValueStore,
  profileKey: string,
  registration: PushRegistration,
): void {
  store.set(pushRegistrationKey(profileKey), JSON.stringify(registration));
}

export function clearPushRegistrationSync(
  store: SyncKeyValueStore,
  profileKey: string,
): void {
  store.remove(pushRegistrationKey(profileKey));
}

/** Defaults to 23:00–08:00 on, per §15.3, until the user changes it. */
export function readQuietHoursSync(
  store: SyncKeyValueStore,
  profileKey: string,
): QuietHours {
  return parse(QuietHoursSchema, store.getString(quietHoursKey(profileKey))) ?? DEFAULT_QUIET_HOURS;
}

export function writeQuietHoursSync(
  store: SyncKeyValueStore,
  profileKey: string,
  quietHours: QuietHours,
): void {
  const checked = v.safeParse(QuietHoursSchema, quietHours);
  if (!checked.success) throw new TypeError("Invalid quiet hours");
  store.set(quietHoursKey(profileKey), JSON.stringify(checked.output));
}

/** Account deletion: this profile's push bookkeeping goes with it. */
export function clearPushProfileSync(store: SyncKeyValueStore, profileKey: string): void {
  store.remove(pushRegistrationKey(profileKey));
  store.remove(quietHoursKey(profileKey));
}

export function readPushPermissionSync(store: SyncKeyValueStore): PushPermission {
  const raw = store.getString(PUSH_PERMISSION_KEY);
  return raw === "granted" || raw === "denied" ? raw : "undetermined";
}

export function writePushPermissionSync(
  store: SyncKeyValueStore,
  permission: PushPermission,
): void {
  store.set(PUSH_PERMISSION_KEY, permission);
}

export function markPushServerAbsentSync(store: SyncKeyValueStore, now: number): void {
  store.set(PUSH_SERVER_ABSENT_KEY, String(now));
}

export function clearPushServerAbsentSync(store: SyncKeyValueStore): void {
  store.remove(PUSH_SERVER_ABSENT_KEY);
}

/** True while a recent 404 says this instance sends no wakes. */
export function isPushServerAbsentSync(store: SyncKeyValueStore, now: number): boolean {
  const raw = store.getString(PUSH_SERVER_ABSENT_KEY);
  if (!raw) return false;
  const at = Number(raw);
  if (!Number.isFinite(at)) return false;
  return now - at >= 0 && now - at < PUSH_ABSENT_TTL_MS;
}

function parse<TSchema extends v.GenericSchema>(
  schema: TSchema,
  raw: string | null | undefined,
): v.InferOutput<TSchema> | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = v.safeParse(schema, JSON.parse(raw));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}
