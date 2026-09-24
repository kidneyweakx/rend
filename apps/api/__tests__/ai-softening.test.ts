// 「用 AI 再軟一次」 — the free quota, the soften token, and publishing with it.
//
// spec.md §3.7's honesty invariants, end to end through the HTTP routes:
//
//   B1  `softenedBy` / `engine` is always the engine that actually ran
//   B2  running out of quota never stops anyone posting
//   B3  a subscriber's hot draft is still 422 — the gate is the original's heat
//   B4  quota is spent only when a model rewrite is adopted (four cases)
//   B5  no Gemini configured ⇒ the quota table is never touched
//   B7  nothing a client sends makes it a subscriber
//
// Gemini is stubbed at `fetch`; nothing leaves the process.

import { AI_FREE_MONTHLY_QUOTA, SoftenResponseSchema, analyzeHeat, soften } from '@repo/core';
import type { Post, SoftenResponse } from '@repo/core';
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { Hono } from 'hono';
import * as v from 'valibot';
import { signSoftenToken, verifySoftenToken } from '../src/ai/soften-token';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { postRoutes } from '../src/routes/posts';
import { softenRoutes } from '../src/routes/soften';
import { issueToken } from '../src/session';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const SECRET = 'test-session-secret';
/** 14:00 in Taipei — well clear of 宵夜模式, which would 409 these drafts. */
const NOW = Date.parse('2026-09-15T06:00:00Z');

/** Warm: worth cooling, not too hot to publish. */
const WARM = '這家店的服務真的很爛！！';
/** What a well-behaved model would say instead. Calm, so it is adopted. */
const GOOD_REWRITE = '這家店的服務我不太喜歡。';
/** Hotter than the rules output, so `acceptModelRewrite` refuses it. */
const BAD_REWRITE = '這家店爛透了，垃圾服務！！！';
const CALM = '今天的便當有滷蛋，很不錯';
const HOT = '你484白癡啊 這種垃圾言論根本就是塔綠班的認知作戰！！！';

let store: ReturnType<typeof createFakeStore>;

/* ── Gemini stub ─────────────────────────────────────────────────────────── */

type GeminiBehaviour = { reply: string } | { status: number } | 'throw';

const realFetch = globalThis.fetch;
let gemini: GeminiBehaviour = { reply: GOOD_REWRITE };
let geminiCalls = 0;

function stubGemini(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes(':generateContent')) throw new Error(`unexpected fetch to ${url}`);
    geminiCalls += 1;
    if (gemini === 'throw') throw new Error('gateway down');
    if ('status' in gemini) return new Response('nope', { status: gemini.status });
    return Response.json({ candidates: [{ content: { parts: [{ text: gemini.reply }] } }] });
  }) as typeof fetch;
}

/* ── Harness ─────────────────────────────────────────────────────────────── */

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/v1/soften', softenRoutes);
  instance.route('/v1/posts', postRoutes);
  return instance;
}

const GEMINI: Partial<Env> = {
  AI_GATEWAY_BASE_URL: 'https://gateway.test/google-ai-studio',
  GEMINI_API_KEY: 'test-gemini-key',
  GEMINI_MODEL: 'gemini-flash-latest',
};

const REVENUECAT: Partial<Env> = {
  REVENUECAT_SECRET_KEY: 'sk_test',
  REVENUECAT_WEBHOOK_SECRET: 'whsec_test',
};

const env = (overrides: Partial<Env> = {}): Env =>
  ({
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET: SECRET,
    ...GEMINI,
    ...REVENUECAT,
    ...overrides,
  }) as Env;

async function sessionFor(userId: string): Promise<string> {
  await createUser(store, NOW, userId);
  return issueToken(SECRET, userId, 0);
}

function post(path: string, token: string, body: unknown, bindings: Env = env()) {
  return app().request(
    path,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    bindings
  );
}

async function softenWithAi(token: string, text = WARM, bindings?: Env): Promise<SoftenResponse> {
  const response = await post('/v1/soften', token, { text, useAi: true }, bindings);
  expect(response.status).toBe(200);
  return v.parse(SoftenResponseSchema, await response.json());
}

async function quotaRows(): Promise<{ user_id: string; period: string; used: number }[]> {
  const { results } = await store.db.prepare('SELECT user_id, period, used FROM ai_quota').all();
  return results as { user_id: string; period: string; used: number }[];
}

async function subscribe(userId: string, environment: 'PRODUCTION' | 'SANDBOX' = 'PRODUCTION') {
  await store.db
    .prepare(
      'INSERT INTO subscriptions (user_id, status, entitlement, product_id, store, original_txn_id,' +
        ' expires_at, environment, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      userId,
      'active',
      'water_bill',
      'water_bill_monthly',
      'APP_STORE',
      `txn_${userId}`,
      NOW + 86_400_000,
      environment,
      NOW
    )
    .run();
}

beforeEach(() => {
  store = createFakeStore();
  gemini = { reply: GOOD_REWRITE };
  geminiCalls = 0;
  setSystemTime(new Date(NOW));
  stubGemini();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
});

describe('the fixtures', () => {
  test('mean what the tests below assume', () => {
    expect(analyzeHeat(WARM).level).toBe('warm');
    expect(analyzeHeat(CALM).level).toBe('calm');
    expect(analyzeHeat(HOT).level).toBe('hot');
    expect(analyzeHeat(GOOD_REWRITE).score).toBeLessThanOrEqual(soften(WARM).residualHeat.score);
    expect(analyzeHeat(BAD_REWRITE).score).toBeGreaterThan(soften(WARM).residualHeat.score);
  });
});

describe('POST /v1/soften', () => {
  test('without useAi is the rules result, uncharged, and never calls the model', async () => {
    const token = await sessionFor('u_me');
    const response = await post('/v1/soften', token, { text: WARM });
    const body = v.parse(SoftenResponseSchema, await response.json());

    expect(body.engine).toBe('rules');
    expect(body.text).toBe(soften(WARM).text);
    expect(body.token).toBeUndefined();
    expect(body.quota).toMatchObject({ limit: AI_FREE_MONTHLY_QUOTA, used: 0, remaining: 5 });
    expect(geminiCalls).toBe(0);
    expect(await quotaRows()).toEqual([]);
  });

  test('an adopted rewrite is labelled gemini-flash, carries a token and costs one', async () => {
    const token = await sessionFor('u_me');
    const body = await softenWithAi(token);

    expect(body.engine).toBe('gemini-flash');
    expect(body.text).toBe(GOOD_REWRITE);
    expect(body.token).toBeString();
    expect(body.quota).toMatchObject({ used: 1, remaining: 4 });
    expect(await quotaRows()).toEqual([{ user_id: 'u_me', period: '2026-09', used: 1 }]);
  });

  describe('B4: quota is spent only when a rewrite is adopted', () => {
    test('a calm draft never calls the model and costs nothing', async () => {
      const token = await sessionFor('u_me');
      const body = await softenWithAi(token, CALM);

      expect(body.engine).toBe('rules');
      expect(geminiCalls).toBe(0);
      expect(await quotaRows()).toEqual([]);
    });

    test('a gateway error costs nothing', async () => {
      gemini = { status: 502 };
      const token = await sessionFor('u_me');
      const body = await softenWithAi(token);

      expect(geminiCalls).toBe(1);
      expect(body.engine).toBe('rules');
      expect(body.token).toBeUndefined();
      expect(await quotaRows()).toEqual([]);
    });

    test('a gateway that throws costs nothing', async () => {
      gemini = 'throw';
      const token = await sessionFor('u_me');
      const body = await softenWithAi(token);

      expect(body.engine).toBe('rules');
      expect(await quotaRows()).toEqual([]);
    });

    test('a rejected rewrite costs nothing', async () => {
      gemini = { reply: BAD_REWRITE };
      const token = await sessionFor('u_me');
      const body = await softenWithAi(token);

      expect(geminiCalls).toBe(1);
      expect(body.engine).toBe('rules');
      expect(await quotaRows()).toEqual([]);
    });

    test('an adopted rewrite costs exactly one', async () => {
      const token = await sessionFor('u_me');
      await softenWithAi(token);
      await softenWithAi(token);
      expect((await quotaRows())[0]?.used).toBe(2);
    });
  });

  test('B1: a rejected rewrite is reported as rules, not as AI', async () => {
    // The model *ran*. What the author gets is the rules text, so that is the
    // engine — an AI badge over a regex is the lie rule 8 is about.
    gemini = { reply: BAD_REWRITE };
    const token = await sessionFor('u_me');
    const body = await softenWithAi(token);

    expect(body.engine).toBe('rules');
    expect(body.text).toBe(soften(WARM).text);
  });

  test('stops calling the model once the month is used up', async () => {
    const token = await sessionFor('u_me');
    for (let i = 0; i < AI_FREE_MONTHLY_QUOTA; i += 1) {
      expect((await softenWithAi(token)).engine).toBe('gemini-flash');
    }
    const callsBefore = geminiCalls;

    const exhausted = await softenWithAi(token);
    expect(exhausted.engine).toBe('rules');
    expect(exhausted.token).toBeUndefined();
    expect(exhausted.quota).toMatchObject({ used: 5, remaining: 0 });
    // Not merely uncharged — not attempted, so it costs us nothing either.
    expect(geminiCalls).toBe(callsBefore);
  });

  test('a new Taipei month is a fresh quota, with no reset job', async () => {
    const token = await sessionFor('u_me');
    for (let i = 0; i < AI_FREE_MONTHLY_QUOTA; i += 1) await softenWithAi(token);

    // 2026-10-01 00:00 Taipei.
    setSystemTime(new Date('2026-09-30T16:00:00Z'));
    const body = await softenWithAi(token);
    expect(body.engine).toBe('gemini-flash');
    expect(body.quota).toMatchObject({ used: 1, remaining: 4 });
  });

  test('two requests racing for the last one get one rewrite between them', async () => {
    const token = await sessionFor('u_me');
    for (let i = 0; i < AI_FREE_MONTHLY_QUOTA - 1; i += 1) await softenWithAi(token);

    const [a, b] = await Promise.all([softenWithAi(token), softenWithAi(token)]);
    expect([a.engine, b.engine].filter((engine) => engine === 'gemini-flash')).toHaveLength(1);
    expect((await quotaRows())[0]?.used).toBe(AI_FREE_MONTHLY_QUOTA);
  });

  test('a subscriber is not counted and is not shown a count', async () => {
    const token = await sessionFor('u_paid');
    await subscribe('u_paid');
    for (let i = 0; i < AI_FREE_MONTHLY_QUOTA + 2; i += 1) {
      expect((await softenWithAi(token)).engine).toBe('gemini-flash');
    }
    const body = await softenWithAi(token);
    expect(body.quota).toMatchObject({ limit: null, remaining: null });
    expect(await quotaRows()).toEqual([]);
  });

  test('B5: without Gemini, useAi is inert and the quota table is never written', async () => {
    const token = await sessionFor('u_me');
    const noAi = env({ GEMINI_API_KEY: undefined });

    for (let i = 0; i < 3; i += 1) {
      const body = await softenWithAi(token, WARM, noAi);
      expect(body.engine).toBe('rules');
      // No quota field is how the app knows there is no button to draw.
      expect(body.quota).toBeUndefined();
      expect(body.token).toBeUndefined();
    }
    expect(geminiCalls).toBe(0);
    expect(await quotaRows()).toEqual([]);
  });

  describe('B7: only the server decides who is a subscriber', () => {
    test('a client claiming isSubscriber gets the free quota', async () => {
      const token = await sessionFor('u_me');
      for (let i = 0; i < AI_FREE_MONTHLY_QUOTA; i += 1) await softenWithAi(token);

      const response = await post('/v1/soften', token, {
        text: WARM,
        useAi: true,
        isSubscriber: true,
        subscription: { status: 'active' },
        app_user_id: 'u_paid',
      });
      const body = v.parse(SoftenResponseSchema, await response.json());
      expect(body.engine).toBe('rules');
      expect(body.quota).toMatchObject({ limit: AI_FREE_MONTHLY_QUOTA, remaining: 0 });
    });

    test('a sandbox subscription does not lift the quota in production', async () => {
      const token = await sessionFor('u_tester');
      await subscribe('u_tester', 'SANDBOX');
      for (let i = 0; i < AI_FREE_MONTHLY_QUOTA; i += 1) await softenWithAi(token);
      expect((await softenWithAi(token)).engine).toBe('rules');
    });

    test('a subscription is worth nothing on an instance without RevenueCat', async () => {
      const token = await sessionFor('u_paid');
      await subscribe('u_paid');
      const noRevenueCat = env({ REVENUECAT_SECRET_KEY: undefined });
      for (let i = 0; i < AI_FREE_MONTHLY_QUOTA; i += 1) await softenWithAi(token, WARM, noRevenueCat);
      expect((await softenWithAi(token, WARM, noRevenueCat)).engine).toBe('rules');
    });
  });
});

describe('the soften token', () => {
  test('round-trips the softened text for the same account and draft', async () => {
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    expect(await verifySoftenToken(SECRET, 'u_me', WARM, token, NOW + 1000)).toBe(GOOD_REWRITE);
  });

  test('is worthless to another account', async () => {
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    expect(await verifySoftenToken(SECRET, 'u_you', WARM, token, NOW)).toBeNull();
  });

  test('does not apply to an edited draft', async () => {
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    expect(await verifySoftenToken(SECRET, 'u_me', `${WARM}。`, token, NOW)).toBeNull();
  });

  test('cannot have its text swapped', async () => {
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    const [exp, , signature] = token.split('.');
    const forged = Buffer.from('我想說什麼就說什麼！！').toString('base64url');
    expect(await verifySoftenToken(SECRET, 'u_me', WARM, `${exp}.${forged}.${signature}`, NOW)).toBeNull();
  });

  test('cannot have its expiry extended', async () => {
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    const [exp, text, signature] = token.split('.');
    const later = String(Number(exp) + 3_600_000);
    expect(await verifySoftenToken(SECRET, 'u_me', WARM, `${later}.${text}.${signature}`, NOW)).toBeNull();
  });

  test('expires after 15 minutes', async () => {
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    expect(await verifySoftenToken(SECRET, 'u_me', WARM, token, NOW + 15 * 60_000 - 1)).not.toBeNull();
    expect(await verifySoftenToken(SECRET, 'u_me', WARM, token, NOW + 15 * 60_000)).toBeNull();
  });

  test('is not a session token', async () => {
    // Same secret, different domain: no soften signature verifies as a session.
    const token = await signSoftenToken(SECRET, 'u_me', WARM, GOOD_REWRITE, NOW);
    const response = await app().request(
      '/v1/soften',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: WARM }),
      },
      env()
    );
    expect(response.status).toBe(401);
  });
});

describe('POST /v1/posts with a soften token', () => {
  async function publish(token: string, body: Record<string, unknown>, bindings?: Env) {
    return post('/v1/posts', token, { category: 'soft_daily', ...body }, bindings);
  }

  test('stores exactly the previewed rewrite, without calling the model again', async () => {
    const session = await sessionFor('u_me');
    const previewed = await softenWithAi(session);
    const callsAfterPreview = geminiCalls;

    const response = await publish(session, { text: WARM, softenToken: previewed.token });
    expect(response.status).toBe(201);
    const stored = (await response.json()) as Post;

    expect(stored.text).toBe(previewed.text);
    expect(stored.softenedBy).toBe('gemini-flash');
    expect(geminiCalls).toBe(callsAfterPreview);
    // Publishing is not a second charge.
    expect((await quotaRows())[0]?.used).toBe(1);
  });

  test('without a token is the rules result, and never calls the model', async () => {
    const session = await sessionFor('u_me');
    const response = await publish(session, { text: WARM });
    const stored = (await response.json()) as Post;

    expect(stored.text).toBe(soften(WARM).text);
    expect(stored.softenedBy).toBe('rules');
    expect(geminiCalls).toBe(0);
    expect(await quotaRows()).toEqual([]);
  });

  test("another account's token falls back to rules, and says so", async () => {
    const mine = await sessionFor('u_me');
    const theirs = await sessionFor('u_you');
    const previewed = await softenWithAi(theirs);

    const response = await publish(mine, { text: WARM, softenToken: previewed.token });
    expect(response.status).toBe(201);
    const stored = (await response.json()) as Post;
    expect(stored.text).toBe(soften(WARM).text);
    expect(stored.softenedBy).toBe('rules');
  });

  test('a token for a different draft falls back to rules', async () => {
    const session = await sessionFor('u_me');
    const previewed = await softenWithAi(session);
    const edited = '這家店的服務真的很爛啦！！';

    const response = await publish(session, { text: edited, softenToken: previewed.token });
    const stored = (await response.json()) as Post;
    expect(stored.softenedBy).toBe('rules');
    expect(stored.text).toBe(soften(edited).text);
  });

  test('an expired or garbage token falls back to rules rather than failing', async () => {
    const session = await sessionFor('u_me');
    const previewed = await softenWithAi(session);
    setSystemTime(new Date(NOW + 16 * 60_000));

    const expired = await publish(session, { text: WARM, softenToken: previewed.token });
    expect(expired.status).toBe(201);
    expect(((await expired.json()) as Post).softenedBy).toBe('rules');

    const garbage = await publish(session, { text: WARM, softenToken: 'not.a.token' });
    expect(garbage.status).toBe(201);
    expect(((await garbage.json()) as Post).softenedBy).toBe('rules');
  });

  test('B2: posting still works with the quota used up', async () => {
    const session = await sessionFor('u_me');
    for (let i = 0; i < AI_FREE_MONTHLY_QUOTA; i += 1) await softenWithAi(session);
    const exhausted = await softenWithAi(session);
    expect(exhausted.quota?.remaining).toBe(0);

    const response = await publish(session, { text: WARM, softenToken: exhausted.token });
    expect(response.status).toBe(201);
    expect(((await response.json()) as Post).softenedBy).toBe('rules');
  });

  describe('B3: a subscription never gets a hot draft published', () => {
    test("a subscriber's hot draft is 422, however calm the AI rewrite is", async () => {
      // The worst case, constructed on purpose: a genuinely signed token whose
      // rewrite is perfectly calm. If the gate looked at the rewrite, this
      // would publish.
      const session = await sessionFor('u_paid');
      await subscribe('u_paid');
      const softenToken = await signSoftenToken(SECRET, 'u_paid', HOT, CALM, NOW);

      const response = await publish(session, { text: HOT, softenToken });
      expect(response.status).toBe(422);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('too_hot');
    });

    test('the soften route does not change the verdict either', async () => {
      gemini = { reply: CALM };
      const session = await sessionFor('u_paid');
      await subscribe('u_paid');

      const previewed = await softenWithAi(session, HOT);
      // `heat` is the original's, whatever the engine did with it.
      expect(previewed.heat.level).toBe('hot');
      const response = await publish(session, { text: HOT, softenToken: previewed.token });
      expect(response.status).toBe(422);
    });
  });
});
