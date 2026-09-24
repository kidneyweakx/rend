// §13.1: push bookkeeping is keyed by profile, lives only on the device, and a
// malformed record reads as absent rather than crashing.

import { describe, expect, test } from "bun:test";
import { DEFAULT_QUIET_HOURS } from "./quiet-hours";
import {
  PUSH_ABSENT_TTL_MS,
  clearPushProfileSync,
  isPushServerAbsentSync,
  markPushServerAbsentSync,
  pushRegistrationKey,
  readPushPermissionSync,
  readPushRegistrationSync,
  readQuietHoursSync,
  writePushPermissionSync,
  writePushRegistrationSync,
  writeQuietHoursSync,
} from "./store";
import { memoryStore } from "./test-helpers";

const A = "account:u_a";
const B = "account:u_b";
const NOW = 1_800_000_000_000;

describe("push store", () => {
  test("registrations never cross profiles", () => {
    const store = memoryStore();
    writePushRegistrationSync(store, A, {
      token: "ExponentPushToken[a]",
      generation: "gen-a",
      wakeEnabled: true,
      registeredAt: NOW,
    });
    expect(readPushRegistrationSync(store, A)?.generation).toBe("gen-a");
    expect(readPushRegistrationSync(store, B)).toBeNull();
  });

  test("a malformed registration reads as none", () => {
    const store = memoryStore();
    store.set(pushRegistrationKey(A), "{not json");
    expect(readPushRegistrationSync(store, A)).toBeNull();
    store.set(pushRegistrationKey(A), JSON.stringify({ token: 1 }));
    expect(readPushRegistrationSync(store, A)).toBeNull();
  });

  test("quiet hours default per profile and are kept apart", () => {
    const store = memoryStore();
    expect(readQuietHoursSync(store, A)).toEqual(DEFAULT_QUIET_HOURS);
    writeQuietHoursSync(store, A, { enabled: true, startHour: 22, endHour: 7 });
    expect(readQuietHoursSync(store, A)).toEqual({ enabled: true, startHour: 22, endHour: 7 });
    expect(readQuietHoursSync(store, B)).toEqual(DEFAULT_QUIET_HOURS);
    expect(() =>
      writeQuietHoursSync(store, A, { enabled: true, startHour: 24, endHour: 7 }),
    ).toThrow();
  });

  test("deleting a profile's push state leaves the other profile's", () => {
    const store = memoryStore();
    for (const profile of [A, B]) {
      writePushRegistrationSync(store, profile, {
        token: `ExponentPushToken[${profile}]`,
        generation: profile,
        wakeEnabled: true,
        registeredAt: NOW,
      });
      writeQuietHoursSync(store, profile, { enabled: false, startHour: 1, endHour: 2 });
    }
    clearPushProfileSync(store, A);
    expect(readPushRegistrationSync(store, A)).toBeNull();
    expect(readQuietHoursSync(store, A)).toEqual(DEFAULT_QUIET_HOURS);
    expect(readPushRegistrationSync(store, B)?.generation).toBe(B);
  });

  test("the permission mirror defaults to never asked", () => {
    const store = memoryStore();
    expect(readPushPermissionSync(store)).toBe("undetermined");
    writePushPermissionSync(store, "denied");
    expect(readPushPermissionSync(store)).toBe("denied");
  });

  test("a 404 hides OS alerts for a day, then lets the next try find out again", () => {
    const store = memoryStore();
    expect(isPushServerAbsentSync(store, NOW)).toBe(false);
    markPushServerAbsentSync(store, NOW);
    expect(isPushServerAbsentSync(store, NOW + 1)).toBe(true);
    expect(isPushServerAbsentSync(store, NOW + PUSH_ABSENT_TTL_MS)).toBe(false);
  });
});
