// Wire contract regressions.
//
// `SessionSchema` is the one schema here that is also a *storage* format: the
// app writes it to MMKV and re-parses it on every cold launch. So a field added
// to it without a default does not fail loudly at review time — it ships, every
// session written by the previous build stops parsing, and everybody is
// silently signed out on upgrade. That already happened once.

import { AccountDeletionSchema } from '../src/auth';
import {
  FORBIDDEN_CANDIDATE_REQUEST_FIELDS,
  FORBIDDEN_PUSH_REQUEST_FIELDS,
  PushDeviceRegisterInputSchema,
  PushWakeToggleInputSchema,
  SessionSchema,
} from '../src/schemas';
import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';

/** Exactly the shape the build before 暴力模式 wrote to MMKV. */
const LEGACY_SESSION = {
  userId: 'u_8d9b9551',
  handle: '軟爛的水豚#3a1f',
  token: 'u_8d9b9551.0.deadbeef',
  fediverseHandle: null,
  authMethods: ['passkey'],
};

describe('SessionSchema', () => {
  test('still parses a session written by an older build', () => {
    const result = v.safeParse(SessionSchema, LEGACY_SESSION);
    expect(result.success).toBe(true);
  });

  test('defaults 暴力模式 off for one, rather than dropping the session', () => {
    // Off is the only safe default: the server is the authority on what gets
    // served, and an app that guessed "on" would go red over a normal feed.
    expect(v.parse(SessionSchema, LEGACY_SESSION).violentMode).toBe(false);
  });

  test('still round-trips a current session', () => {
    const current = { ...LEGACY_SESSION, violentMode: true };
    expect(v.parse(SessionSchema, current).violentMode).toBe(true);
  });

  test('rejects a session missing something it cannot default', () => {
    // The guard is a default per field, not a loosened schema — a session with
    // no token is not a session, and quietly accepting one would put a
    // `undefined` bearer on every request.
    const { token: _token, ...noToken } = LEGACY_SESSION;
    expect(v.safeParse(SessionSchema, noToken).success).toBe(false);
  });
});

describe('AccountDeletionSchema', () => {
  test('keeps every deletion count the server reports', () => {
    const parsed = v.parse(AccountDeletionSchema, {
      complete: true,
      posts: 1,
      reactions: 2,
      reports: 3,
      blocks: 4,
      topicLinks: 5,
      credentials: 6,
      followers: 7,
      subscriptions: 8,
      linkedAccounts: 9,
    });

    expect(parsed.subscriptions).toBe(8);
    expect(parsed.linkedAccounts).toBe(9);
  });
});

describe('push device inputs — §4.1 and §15.3', () => {
  const token = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';

  test('a bare token registers, and registering is the opt-in', () => {
    expect(v.parse(PushDeviceRegisterInputSchema, { token })).toEqual({ token, wakeEnabled: true });
    expect(v.safeParse(PushDeviceRegisterInputSchema, { token: 'ExpoPushToken[abc]' }).success).toBe(true);
  });

  test('covers everything the candidate API refuses', () => {
    for (const field of FORBIDDEN_CANDIDATE_REQUEST_FIELDS) {
      expect(FORBIDDEN_PUSH_REQUEST_FIELDS).toContain(field);
    }
  });

  test.each(FORBIDDEN_PUSH_REQUEST_FIELDS.map((field) => [field]))('rejects `%s`', (field) => {
    expect(v.safeParse(PushDeviceRegisterInputSchema, { token, [field]: 'x' }).success).toBe(false);
    expect(
      v.safeParse(PushWakeToggleInputSchema, { token, enabled: true, [field]: 'x' }).success
    ).toBe(false);
  });

  test('rejects anything that is not an Expo push token', () => {
    for (const bad of ['', 'apns-token', 'ExponentPushToken[]', 'ExponentPushToken[a b]']) {
      expect(v.safeParse(PushDeviceRegisterInputSchema, { token: bad }).success).toBe(false);
    }
  });
});
