// 資訊提醒: device tokens and the content-free wake cron. Client-owned feed spec
// §15.3, Phase 7.
//
// What is pinned here:
//
//   - the whole feature 404s, and the cron touches nothing, unless configured;
//   - registration is idempotent per account and a token moves between
//     accounts with a fresh generation;
//   - the routes refuse every §4.1 field and every schedule field;
//   - a wake is exactly `{ to, data: { kind, generation }, _contentAvailable,
//     priority }` — nothing that says what the person reads;
//   - at most two wakes per device per Taipei day, only for eligible accounts;
//   - DeviceNotRegistered, from a ticket or a receipt, disables the token.
//
// The Expo push service is an injected fetch; nothing leaves the process.

import {
  FORBIDDEN_PUSH_REQUEST_FIELDS,
  PUSH_DEVICES_PER_ACCOUNT_MAX,
  PUSH_WAKES_PER_DAY_MAX,
  PushDeviceResponseSchema,
  PushUnregisterResponseSchema,
  PushWakeDataSchema,
  type SourceRef,
} from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import * as v from 'valibot';
import { deleteAccount } from '../src/account/delete';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { EXPO_PUSH_RECEIPTS_URL, EXPO_PUSH_SEND_URL, type Fetcher } from '../src/push/expo';
import { runWakes, WAKE_WINDOW_HOURS, wakeSlotAt } from '../src/push/wake';
import { pushRoutes } from '../src/routes/push';
import { issueToken } from '../src/session';
import { subscribe } from '../src/storage/sources';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-session-secret';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 2026-09-24 00:00 Taipei. */
const TAIPEI_MIDNIGHT = Date.parse('2026-09-23T16:00:00Z');
const NOON = TAIPEI_MIDNIGHT + 12 * HOUR;
const EVENING = TAIPEI_MIDNIGHT + 19 * HOUR;
const CAT: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '貓' };

const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

let store: ReturnType<typeof createFakeStore>;

interface Call {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}
let calls: Call[];
/** Ticket error per token; absent ⇒ ok. */
let ticketErrors: Map<string, string>;
/** Receipt per ticket id; absent ⇒ not ready yet. */
let receipts: Map<string, { status: 'ok' } | { status: 'error'; details: { error: string } }>;
let sendStatus: number;

const stubFetch: Fetcher = async (url, init) => {
  const body = JSON.parse(String(init?.body));
  calls.push({ url, headers: { ...(init?.headers as Record<string, string>) }, body });
  if (url === EXPO_PUSH_SEND_URL) {
    if (sendStatus !== 200) return new Response('nope', { status: sendStatus });
    const data = (body as Array<{ to: string }>).map((message) => {
      const error = ticketErrors.get(message.to);
      return error
        ? { status: 'error', message: 'x', details: { error } }
        : { status: 'ok', id: `ticket:${message.to}` };
    });
    return Response.json({ data });
  }
  if (url === EXPO_PUSH_RECEIPTS_URL) {
    const data: Record<string, unknown> = {};
    for (const id of (body as { ids: string[] }).ids) {
      const receipt = receipts.get(id);
      if (receipt) data[id] = receipt;
    }
    return Response.json({ data });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const sends = () => calls.filter((call) => call.url === EXPO_PUSH_SEND_URL);
const sentMessages = () => sends().flatMap((call) => call.body as Array<Record<string, unknown>>);

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/push', pushRoutes);
  return instance;
}

const env = (overrides: Partial<Env> = {}): Env =>
  ({
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET: SECRET,
    PUSH_WAKE_ENABLED: 'true',
    ...overrides,
  }) as Env;

/** A signed-in account, following one source unless told otherwise. */
async function account(userId: string, options: { follows?: boolean } = {}): Promise<string> {
  await createUser(store, NOON, userId);
  if (options.follows !== false) await subscribe(store, userId, CAT, 'cat_calories', NOON);
  return issueToken(SECRET, userId, 0);
}

function call(
  method: string,
  path: string,
  session: string | null,
  body: unknown,
  bindings = env()
) {
  return app().request(
    `/v1/push${path}`,
    {
      method,
      headers: {
        'content-type': 'application/json',
        ...(session ? { authorization: `Bearer ${session}` } : {}),
      },
      body: JSON.stringify(body),
    },
    bindings
  );
}

const register = (session: string, body: unknown, bindings?: Env) =>
  call('PUT', '/device', session, body, bindings);
const toggle = (session: string, body: unknown) => call('PUT', '/device/wake', session, body);
const unregister = (session: string, body: unknown) =>
  call('POST', '/device/unregister', session, body);

async function registered(session: string, token: string, wakeEnabled?: boolean) {
  const response = await register(session, wakeEnabled === undefined ? { token } : { token, wakeEnabled });
  expect(response.status).toBe(200);
  return v.parse(PushDeviceResponseSchema, await response.json());
}

interface Row {
  token: string;
  user_id: string;
  generation: string;
  wake_enabled: number;
  disabled_at: number | null;
  last_wake_slot: string;
  receipt_id: string | null;
}

async function rows(): Promise<Row[]> {
  const { results } = await store.db.prepare('SELECT * FROM push_devices ORDER BY token').all<Row>();
  return results;
}

const tokenFor = (index: number) =>
  `ExponentPushToken[device${String(index).padStart(16, '0')}]`;

beforeEach(() => {
  store = createFakeStore();
  calls = [];
  ticketErrors = new Map();
  receipts = new Map();
  sendStatus = 200;
});

describe('the gate', () => {
  test('every route 404s without PUSH_WAKE_ENABLED — before authentication', async () => {
    const session = await account('u_a');
    const off = env({ PUSH_WAKE_ENABLED: undefined });

    expect((await register(session, { token: TOKEN_A }, off)).status).toBe(404);
    expect((await call('PUT', '/device/wake', session, { token: TOKEN_A, enabled: true }, off)).status).toBe(404);
    expect((await call('POST', '/device/unregister', session, { token: TOKEN_A }, off)).status).toBe(404);
    // Not 401 either: nothing here to be locked out of.
    expect((await call('PUT', '/device', null, { token: TOKEN_A }, off)).status).toBe(404);
  });

  test('only the literal `true` turns it on', async () => {
    const session = await account('u_a');
    expect((await register(session, { token: TOKEN_A }, env({ PUSH_WAKE_ENABLED: '1' }))).status).toBe(404);
    expect((await register(session, { token: TOKEN_A }, env({ PUSH_WAKE_ENABLED: '' }))).status).toBe(404);
  });

  test('the cron step is a no-op: no fetch, no D1 write', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);

    const summary = await runWakes(env({ PUSH_WAKE_ENABLED: undefined }), stubFetch, NOON);

    expect(summary).toBeNull();
    expect(calls).toEqual([]);
    expect((await rows())[0]!.last_wake_slot).toBe('');
  });
});

describe('registration', () => {
  test('guests cannot register — OS alerts are signed-in only', async () => {
    expect((await call('PUT', '/device', null, { token: TOKEN_A })).status).toBe(401);
  });

  test('stores the token and hands back a generation', async () => {
    const session = await account('u_a');
    const result = await registered(session, TOKEN_A);

    expect(result.wakeEnabled).toBe(true);
    expect(result.generation.length).toBeGreaterThan(0);
    const [row] = await rows();
    expect(row).toMatchObject({ token: TOKEN_A, user_id: 'u_a', generation: result.generation, wake_enabled: 1 });
  });

  test('is idempotent for the same account: one row, same generation', async () => {
    const session = await account('u_a');
    const first = await registered(session, TOKEN_A);
    const second = await registered(session, TOKEN_A, false);

    expect(second.generation).toBe(first.generation);
    expect(second.wakeEnabled).toBe(false);
    expect(await rows()).toHaveLength(1);
  });

  test('a token registered by another account moves, with a new generation', async () => {
    const a = await account('u_a');
    const b = await account('u_b');
    const before = await registered(a, TOKEN_A);

    const after = await registered(b, TOKEN_A);

    expect(after.generation).not.toBe(before.generation);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]!.user_id).toBe('u_b');
    // The old owner can no longer touch it.
    expect((await toggle(a, { token: TOKEN_A, enabled: false })).status).toBe(404);
    const stale = v.parse(PushUnregisterResponseSchema, await (await unregister(a, { token: TOKEN_A })).json());
    expect(stale.removed).toBe(false);
    expect(await rows()).toHaveLength(1);
  });

  test('moving keeps the wake bookkeeping, so a switch cannot double-wake a window', async () => {
    const a = await account('u_a');
    const b = await account('u_b');
    await registered(a, TOKEN_A);
    await runWakes(env(), stubFetch, NOON);

    await registered(b, TOKEN_A);
    await runWakes(env(), stubFetch, NOON + 20 * MINUTE);

    expect(sentMessages()).toHaveLength(1);
  });

  test(`an account keeps at most ${PUSH_DEVICES_PER_ACCOUNT_MAX} devices, dropping the stalest`, async () => {
    const session = await account('u_a');
    for (let i = 0; i <= PUSH_DEVICES_PER_ACCOUNT_MAX; i += 1) {
      await registered(session, tokenFor(i));
      // Distinct updated_at, so "stalest" is well defined.
      await Bun.sleep(2);
    }
    const tokens = (await rows()).map((row) => row.token);
    expect(tokens).toHaveLength(PUSH_DEVICES_PER_ACCOUNT_MAX);
    expect(tokens).not.toContain(tokenFor(0));
  });

  test('rejects something that is not an Expo push token', async () => {
    const session = await account('u_a');
    expect((await register(session, { token: 'apns:abcdef' })).status).toBe(400);
    expect((await register(session, { token: `ExponentPushToken[${'x'.repeat(300)}]` })).status).toBe(400);
    expect(await rows()).toEqual([]);
  });
});

describe('§4.1 — what the push routes never receive', () => {
  test.each(FORBIDDEN_PUSH_REQUEST_FIELDS.map((field) => [field]))(
    'register rejects `%s`',
    async (field) => {
      const session = await account('u_a');
      const response = await register(session, { token: TOKEN_A, [field]: 'anything' });
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('invalid_request');
      expect(await rows()).toEqual([]);
    }
  );

  test('the switch and unregister are strict too', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);
    expect((await toggle(session, { token: TOKEN_A, enabled: false, quietHours: [23, 8] })).status).toBe(400);
    expect((await unregister(session, { token: TOKEN_A, cupName: '日常杯' })).status).toBe(400);
    expect((await rows())[0]!.wake_enabled).toBe(1);
  });

  test('a stored row has no column that could hold interests or a schedule', async () => {
    const { results } = await store.db
      .prepare("SELECT name FROM pragma_table_info('push_devices') ORDER BY cid")
      .all<{ name: string }>();
    expect(results.map((column) => column.name)).toEqual([
      'token',
      'user_id',
      'generation',
      'wake_enabled',
      'disabled_at',
      'registered_at',
      'updated_at',
      'last_wake_slot',
      'last_wake_at',
      'receipt_id',
    ]);
  });
});

describe('wake switch and unregister', () => {
  test('the switch turns wakes off and on without changing the generation', async () => {
    const session = await account('u_a');
    const { generation } = await registered(session, TOKEN_A);

    const off = v.parse(PushDeviceResponseSchema, await (await toggle(session, { token: TOKEN_A, enabled: false })).json());
    expect(off).toEqual({ generation, wakeEnabled: false });
    await runWakes(env(), stubFetch, NOON);
    expect(sends()).toEqual([]);

    await toggle(session, { token: TOKEN_A, enabled: true });
    await runWakes(env(), stubFetch, EVENING);
    expect(sentMessages()).toHaveLength(1);
  });

  test('the switch 404s for a token this account never registered', async () => {
    const session = await account('u_a');
    expect((await toggle(session, { token: TOKEN_A, enabled: true })).status).toBe(404);
  });

  test('unregister removes the row, and is idempotent', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);

    const first = v.parse(PushUnregisterResponseSchema, await (await unregister(session, { token: TOKEN_A })).json());
    const second = v.parse(PushUnregisterResponseSchema, await (await unregister(session, { token: TOKEN_A })).json());

    expect(first.removed).toBe(true);
    expect(second.removed).toBe(false);
    expect(await rows()).toEqual([]);
  });

  test('a re-registration after unregister is a new generation', async () => {
    const session = await account('u_a');
    const first = await registered(session, TOKEN_A);
    await unregister(session, { token: TOKEN_A });
    const second = await registered(session, TOKEN_A);
    expect(second.generation).not.toBe(first.generation);
  });
});

describe('the wake payload is content-free', () => {
  test('exactly { to, data: { kind, generation }, _contentAvailable, priority } — nothing else', async () => {
    const session = await account('u_a');
    const { generation } = await registered(session, TOKEN_A);

    await runWakes(env(), stubFetch, NOON);

    expect(sends()).toHaveLength(1);
    expect(sends()[0]!.body).toEqual([
      {
        to: TOKEN_A,
        data: { kind: 'wake', generation },
        _contentAvailable: true,
        priority: 'normal',
      },
    ]);
    // What the device parses is exactly what the core schema describes.
    const [message] = sentMessages();
    expect(v.parse(PushWakeDataSchema, message!.data)).toEqual({ kind: 'wake', generation });
    for (const key of ['title', 'body', 'subtitle', 'sound', 'badge', 'categoryId']) {
      expect(message).not.toHaveProperty(key);
    }
  });

  test('sends the access token only when one is configured', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);

    await runWakes(env(), stubFetch, NOON);
    expect(sends()[0]!.headers).not.toHaveProperty('authorization');

    await runWakes(env({ EXPO_PUSH_ACCESS_TOKEN: 'expo-secret' }), stubFetch, EVENING);
    expect(sends()[1]!.headers.authorization).toBe('Bearer expo-secret');
  });

  test('batches at most 100 messages per Expo request', async () => {
    for (let i = 0; i < 150; i += 1) {
      await registered(await account(`u_${i}`), tokenFor(i));
    }

    const summary = await runWakes(env(), stubFetch, NOON);

    expect(sends().map((call) => (call.body as unknown[]).length)).toEqual([100, 50]);
    expect(summary).toMatchObject({ woken: 150, deferred: 0, failed: 0 });
  });
});

describe('at most two wakes per device per Taipei day', () => {
  test('the windows are the documented two', () => {
    expect(WAKE_WINDOW_HOURS.length).toBe(PUSH_WAKES_PER_DAY_MAX);
    expect(wakeSlotAt(NOON)).toBe('2026-09-24T12');
    expect(wakeSlotAt(NOON + 59 * MINUTE)).toBe('2026-09-24T12');
    expect(wakeSlotAt(EVENING + 30 * MINUTE)).toBe('2026-09-24T19');
    expect(wakeSlotAt(NOON - MINUTE)).toBeNull();
    expect(wakeSlotAt(NOON + HOUR)).toBeNull();
    // Taipei 23:00, well inside the default quiet hours and 宵夜模式.
    expect(wakeSlotAt(TAIPEI_MIDNIGHT + 23 * HOUR)).toBeNull();
  });

  test('every 15-minute cron run for a whole day wakes each device exactly twice', async () => {
    const a = await account('u_a');
    const b = await account('u_b');
    await registered(a, TOKEN_A);
    await registered(b, TOKEN_B);

    for (let at = TAIPEI_MIDNIGHT; at < TAIPEI_MIDNIGHT + 24 * HOUR; at += 15 * MINUTE) {
      await runWakes(env(), stubFetch, at);
    }

    const perToken = new Map<string, number>();
    for (const message of sentMessages()) {
      perToken.set(String(message.to), (perToken.get(String(message.to)) ?? 0) + 1);
    }
    expect(perToken.get(TOKEN_A)).toBe(PUSH_WAKES_PER_DAY_MAX);
    expect(perToken.get(TOKEN_B)).toBe(PUSH_WAKES_PER_DAY_MAX);
  });

  test('a failed send still spends the window — the ceiling is hard, not hopeful', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);

    sendStatus = 503;
    const failed = await runWakes(env(), stubFetch, NOON);
    sendStatus = 200;
    await runWakes(env(), stubFetch, NOON + 15 * MINUTE);

    expect(failed).toMatchObject({ failed: 1, woken: 0 });
    expect(sends()).toHaveLength(1);
  });

  test('only accounts with explicit eligibility — at least one followed source', async () => {
    const follows = await account('u_follows');
    const idle = await account('u_idle', { follows: false });
    await registered(follows, TOKEN_A);
    await registered(idle, TOKEN_B);

    await runWakes(env(), stubFetch, NOON);

    expect(sentMessages().map((message) => message.to)).toEqual([TOKEN_A]);
  });
});

describe('DeviceNotRegistered', () => {
  test('a ticket error disables the token, and it is not tried again', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);
    ticketErrors.set(TOKEN_A, 'DeviceNotRegistered');

    const summary = await runWakes(env(), stubFetch, NOON);
    expect(summary).toMatchObject({ disabled: 1, woken: 0 });
    expect((await rows())[0]!.disabled_at).not.toBeNull();

    ticketErrors.clear();
    await runWakes(env(), stubFetch, EVENING);
    expect(sends()).toHaveLength(1);
  });

  test('a receipt error disables the token on a later run', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);
    await runWakes(env(), stubFetch, NOON);
    expect((await rows())[0]!.receipt_id).toBe(`ticket:${TOKEN_A}`);

    // Too early: Expo has had no time to produce a receipt.
    await runWakes(env(), stubFetch, NOON + 5 * MINUTE);
    expect(calls.filter((c) => c.url === EXPO_PUSH_RECEIPTS_URL)).toHaveLength(0);

    receipts.set(`ticket:${TOKEN_A}`, { status: 'error', details: { error: 'DeviceNotRegistered' } });
    const summary = await runWakes(env(), stubFetch, NOON + 30 * MINUTE);

    expect(summary).toMatchObject({ receipts: 1, disabled: 1 });
    const [row] = await rows();
    expect(row!.disabled_at).not.toBeNull();
    expect(row!.receipt_id).toBeNull();

    await runWakes(env(), stubFetch, EVENING);
    expect(sends()).toHaveLength(1);
  });

  test('an ok receipt just stops being pending', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);
    await runWakes(env(), stubFetch, NOON);
    receipts.set(`ticket:${TOKEN_A}`, { status: 'ok' });

    await runWakes(env(), stubFetch, NOON + 30 * MINUTE);

    const [row] = await rows();
    expect(row!.receipt_id).toBeNull();
    expect(row!.disabled_at).toBeNull();
  });

  test('re-registering a disabled token revives it', async () => {
    const session = await account('u_a');
    await registered(session, TOKEN_A);
    ticketErrors.set(TOKEN_A, 'DeviceNotRegistered');
    await runWakes(env(), stubFetch, NOON);
    ticketErrors.clear();

    await registered(session, TOKEN_A);
    await runWakes(env(), stubFetch, EVENING);

    expect(sends()).toHaveLength(2);
    expect((await rows())[0]!.disabled_at).toBeNull();
  });
});

describe('account deletion', () => {
  test('clears every device token the account held, and nobody else’s', async () => {
    const gone = await account('u_gone');
    const stays = await account('u_stays');
    await registered(gone, TOKEN_A);
    await registered(gone, tokenFor(1));
    await registered(stays, TOKEN_B);

    await deleteAccount(store, 'u_gone');

    expect((await rows()).map((row) => row.token)).toEqual([TOKEN_B]);
    await runWakes(env(), stubFetch, NOON);
    expect(sentMessages().map((message) => message.to)).toEqual([TOKEN_B]);
  });
});
