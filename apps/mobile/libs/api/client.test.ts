// A route group the server 404s as a whole (訂閱 without RevenueCat) is an
// absent feature: the UI hides, it does not draw an error. Every other failure
// still throws — an outage must never read as "this server sells nothing".

import { afterEach, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ApiError, apiRequest, featureAbsentOn404 } from './client';

const realFetch = globalThis.fetch;

function respondWith(status: number, body: unknown): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const Schema = v.object({ status: v.string() });

describe('featureAbsentOn404', () => {
  test('404 ⇒ null: the feature does not exist here', async () => {
    respondWith(404, { error: { code: 'not_found', message: 'Subscriptions are not configured.' } });
    expect(await featureAbsentOn404(apiRequest('/v1/subscription', { schema: Schema }))).toBeNull();
  });

  test('a success passes straight through', async () => {
    respondWith(200, { status: 'none' });
    expect(await featureAbsentOn404(apiRequest('/v1/subscription', { schema: Schema }))).toEqual({
      status: 'none',
    });
  });

  test('a 502 is not "absent" — it throws', async () => {
    respondWith(502, {
      error: { code: 'subscription_unreachable', message: '現在問不到訂閱狀態' },
    });
    const request = featureAbsentOn404(apiRequest('/v1/subscription/refresh', { method: 'POST' }));
    await expect(request).rejects.toBeInstanceOf(ApiError);
  });

  test('offline is not "absent" either', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    const request = featureAbsentOn404(apiRequest('/v1/subscription', { schema: Schema }));
    await expect(request).rejects.toMatchObject({ code: 'offline' });
  });
});
