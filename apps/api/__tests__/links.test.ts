// 連結帳號 storage.
//
// These tokens are the only third-party credentials xrend holds, so the tests
// here are about the properties that would be quiet security bugs rather than
// visible ones: a state that can be replayed, a token that reaches a response,
// and a deleted account that leaves a live credential behind.

import { beforeEach, describe, expect, test } from 'bun:test';
import { deleteAccount } from '../src/account/delete';
import {
  consumeState,
  createState,
  deleteLink,
  forgetLinks,
  getApp,
  getLink,
  listLinks,
  putApp,
  putLink,
  toWireLink,
  type StoredLink,
} from '../src/storage/links';
import { createUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-04T06:00:00Z');

let bucket: ReturnType<typeof createFakeBucket>;

function link(host: string): StoredLink {
  return {
    host,
    handle: `@someone@${host}`,
    name: '某人',
    accessToken: 'secret-token-do-not-leak',
    linkedAt: NOW,
  };
}

beforeEach(() => {
  bucket = createFakeBucket();
});

describe('the wire shape', () => {
  test('cannot carry the access token', () => {
    const wire = toWireLink(link('g0v.social'));
    expect(Object.values(wire)).not.toContain('secret-token-do-not-leak');
    expect(JSON.stringify(wire)).not.toContain('secret-token');
    expect(wire).toEqual({
      host: 'g0v.social',
      handle: '@someone@g0v.social',
      name: '某人',
      linkedAt: NOW,
    });
  });
});

describe('links', () => {
  test('round-trip and list per account', async () => {
    await putLink(bucket, 'u_a', link('g0v.social'));
    await putLink(bucket, 'u_a', link('klog.tw'));
    await putLink(bucket, 'u_b', link('g0v.social'));

    expect((await listLinks(bucket, 'u_a')).map((l) => l.host).sort()).toEqual([
      'g0v.social',
      'klog.tw',
    ]);
    expect((await listLinks(bucket, 'u_b')).map((l) => l.host)).toEqual(['g0v.social']);
    expect((await getLink(bucket, 'u_a', 'klog.tw'))?.accessToken).toBe('secret-token-do-not-leak');
  });

  test('unlinking deletes rather than deactivates', async () => {
    // A stored credential nobody can see and nobody can revoke is worse than
    // not having the feature at all.
    await putLink(bucket, 'u_a', link('g0v.social'));
    await deleteLink(bucket, 'u_a', 'g0v.social');
    expect(await getLink(bucket, 'u_a', 'g0v.social')).toBeNull();
  });
});

describe('the OAuth client registry', () => {
  test('is per host, not per user', async () => {
    // A client id identifies the application. Minting one per person would put
    // a row of duplicate xrends in every instance's admin panel.
    const app = { clientId: 'cid', clientSecret: 'shh', redirectUri: 'xrend://oauth/mastodon' };
    await putApp(bucket, 'g0v.social', app);

    expect(await getApp(bucket, 'g0v.social')).toEqual(app);
    expect(await getApp(bucket, 'klog.tw')).toBeNull();
  });
});

describe('authorization state', () => {
  test('carries the account and host it was minted for', async () => {
    const state = await createState(bucket, 'u_a', 'g0v.social', NOW);
    expect(await consumeState(bucket, state, NOW + 1000)).toEqual({
      userId: 'u_a',
      host: 'g0v.social',
    });
  });

  test('is single use', async () => {
    // Without this the callback is decoration rather than a binding: a captured
    // redirect could be replayed to attach an account more than once.
    const state = await createState(bucket, 'u_a', 'g0v.social', NOW);
    expect(await consumeState(bucket, state, NOW + 1000)).not.toBeNull();
    expect(await consumeState(bucket, state, NOW + 2000)).toBeNull();
  });

  test('an expired state is consumed too, not just refused', async () => {
    // Leaving it in place would let a caller keep testing the same key.
    const state = await createState(bucket, 'u_a', 'g0v.social', NOW);
    const late = NOW + 11 * 60 * 1000;

    expect(await consumeState(bucket, state, late)).toBeNull();
    const listed = await bucket.list({ prefix: 'oauth/state/' });
    expect(listed.objects).toHaveLength(0);
  });

  test('an unknown state is simply not there', async () => {
    expect(await consumeState(bucket, 'never-minted', NOW)).toBeNull();
  });
});

describe('account deletion', () => {
  test('takes the tokens with it', async () => {
    // An account that is gone must not leave a live credential on somebody
    // else's server with nobody left to revoke it from this side.
    await createUser(bucket, NOW, 'u_a');
    await putLink(bucket, 'u_a', link('g0v.social'));
    await putLink(bucket, 'u_a', link('klog.tw'));
    await putLink(bucket, 'u_b', link('g0v.social'));

    const summary = await deleteAccount(bucket, 'u_a');

    expect(summary.linkedAccounts).toBe(2);
    expect(await listLinks(bucket, 'u_a')).toEqual([]);
    // Somebody else's link on the same host is untouched.
    expect(await getLink(bucket, 'u_b', 'g0v.social')).not.toBeNull();
  });

  test('forgetLinks reports what it reached', async () => {
    await putLink(bucket, 'u_a', link('g0v.social'));
    expect(await forgetLinks(bucket, 'u_a')).toEqual({ count: 1, truncated: false });
  });
});
