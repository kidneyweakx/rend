// RFC 9727. The catalog is always served, describes whichever host answered,
// and never claims a machine-readable description that does not exist.

import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings } from '../src/env';
import { wellKnownRoutes } from '../src/routes/well-known';

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.route('/', wellKnownRoutes);
  return instance;
}

describe('/.well-known/api-catalog', () => {
  test('is a linkset anchored on the requesting origin', async () => {
    const res = await app().request('https://xrend.app/.well-known/api-catalog', {}, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toStartWith('application/linkset+json');

    const body = (await res.json()) as {
      linkset: Array<Record<string, unknown> & { anchor: string }>;
    };
    expect(body.linkset).toHaveLength(1);
    const [entry] = body.linkset;
    expect(entry!.anchor).toBe('https://xrend.app/v1/');
    expect(entry!['service-doc']).toEqual([
      { href: 'https://xrend.app/developers', type: 'text/html' },
      { href: 'https://xrend.app/developers.md', type: 'text/markdown' },
    ]);
  });

  test('a workers.dev request describes workers.dev, not the custom domain', async () => {
    const res = await app().request('https://xrend-api.example.workers.dev/.well-known/api-catalog', {}, {});
    const body = (await res.json()) as { linkset: Array<{ anchor: string }> };
    expect(body.linkset[0]!.anchor).toBe('https://xrend-api.example.workers.dev/v1/');
  });

  test('does not advertise an OpenAPI description xrend does not have', async () => {
    const res = await app().request('https://xrend.app/.well-known/api-catalog', {}, {});
    const body = (await res.json()) as { linkset: Array<Record<string, unknown>> };
    expect(body.linkset[0]).not.toHaveProperty('service-desc');
  });

  test('advertises itself with rel="api-catalog", HEAD included', async () => {
    const res = await app().request(
      'https://xrend.app/.well-known/api-catalog',
      { method: 'HEAD' },
      {}
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('link')).toBe(
      '<https://xrend.app/.well-known/api-catalog>; rel="api-catalog"'
    );
  });
});
