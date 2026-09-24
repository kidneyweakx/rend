// Polling reconciliation: a read of a source also corrects what that source
// already brought in.
//
// The window is the whole claim. Inside it, a post missing from the read is gone
// upstream and a post whose words changed is re-imported; outside it, nothing
// is touched, because falling off the first page is not the same as being
// deleted.

import { sourceId, type SourceRef } from '@repo/core';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Env } from '../src/env';
import { runSourceNow } from '../src/fediverse/bootstrap';
import { findIngested } from '../src/storage/fediverse';
import { getPost } from '../src/storage/posts';
import { listSourcePosts, subscribe } from '../src/storage/sources';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const CAT: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '貓' };
const DAILY: SourceRef = { kind: 'tag', host: 'klog.tw', tag: '日常' };
const BASE = Date.parse('2026-08-02T06:00:00Z');
const MINUTE = 60_000;

interface Status {
  uri: string;
  url: string;
  content: string;
  created_at: string;
  visibility: string;
  account: { acct: string };
  tags: { name: string }[];
  spoiler_text?: string;
}

function status(n: number, content = `第${n}隻貓今天也很軟爛`, overrides: Partial<Status> = {}): Status {
  return {
    uri: `https://klog.tw/users/someone/statuses/${n}`,
    url: `https://klog.tw/@someone/${n}`,
    content: `<p>${content}</p>`,
    created_at: new Date(BASE + n * MINUTE).toISOString(),
    visibility: 'public',
    account: { acct: 'someone' },
    tags: [],
    ...overrides,
  };
}

const realFetch = globalThis.fetch;
let served: Status[] = [];
let store: ReturnType<typeof createFakeStore>;
let env: Env;

beforeEach(() => {
  store = createFakeStore();
  env = { XREND_BUCKET: store.bucket, XREND_DB: store.db, SESSION_SECRET: 'test-secret' };
  served = [];
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(served), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function postFor(n: number) {
  const id = await findIngested(store.bucket, status(n).uri, status(n).url);
  return id ? getPost(store, id) : null;
}

describe('a later read of the same source', () => {
  test('removes what vanished inside its window, rewrites what was edited, leaves the rest', async () => {
    await createUser(store, BASE, 'u_a');
    await subscribe(store, 'u_a', CAT, 'cat_calories', BASE);

    // Newest first, as Mastodon serves them. 0 is older than anything the
    // second read will cover.
    served = [status(4), status(3), status(2), status(1), status(0)];
    expect((await runSourceNow(env, CAT, 'cat_calories')).imported).toBe(5);
    const deleted = (await postFor(3))!;
    const edited = (await postFor(2))!;
    const outside = (await postFor(0))!;

    // 3 deleted upstream, 2 edited, 0 fell off the page.
    served = [status(4), status(2, '第二隻貓換了新的紙箱'), status(1)];
    const summary = await runSourceNow(env, CAT, 'cat_calories');

    expect(summary.withdrawn).toBe(1);
    expect(summary.updated).toBe(1);
    expect(await getPost(store, deleted.id)).toBeNull();
    // Both markers are forgotten, so a restored post can come back.
    expect(await findIngested(store.bucket, status(3).uri, status(3).url)).toBeNull();

    const rewritten = await getPost(store, edited.id);
    expect(rewritten?.text).toBe('第二隻貓換了新的紙箱');
    expect(rewritten?.originalText).toBe('第二隻貓換了新的紙箱');
    expect(rewritten?.createdAt).toBe(edited.createdAt);

    expect(await getPost(store, outside.id)).toEqual(outside);
    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).toHaveLength(4);
  });

  test('an unchanged read changes nothing', async () => {
    served = [status(2), status(1)];
    await runSourceNow(env, CAT, 'cat_calories');
    const before = await postFor(1);

    const summary = await runSourceNow(env, CAT, 'cat_calories');
    expect(summary.withdrawn).toBe(0);
    expect(summary.updated).toBe(0);
    expect(await postFor(1)).toEqual(before);
  });

  test('a post that gained a content warning is withdrawn even though it is still listed', async () => {
    served = [status(2), status(1)];
    await runSourceNow(env, CAT, 'cat_calories');
    const warned = (await postFor(1))!;

    // The reader drops a CW'd status, so it is absent from the notes while its
    // timestamp is still inside the window the read vouches for.
    served = [status(2), status(1, undefined, { spoiler_text: '劇透' })];
    const summary = await runSourceNow(env, CAT, 'cat_calories');

    expect(summary.withdrawn).toBe(1);
    expect(await getPost(store, warned.id)).toBeNull();
  });

  test('an edit that turns a post into a fight withdraws it', async () => {
    served = [status(2), status(1)];
    await runSourceNow(env, CAT, 'cat_calories');
    const calm = (await postFor(1))!;

    served = [status(2), status(1, '又是那些覺青在認知作戰，一群垃圾')];
    await runSourceNow(env, CAT, 'cat_calories');

    expect(await getPost(store, calm.id)).toBeNull();
  });

  test('a tag that lost a post only lets go of it while another polled source still carries it', async () => {
    await createUser(store, BASE, 'u_a');
    await subscribe(store, 'u_a', CAT, 'cat_calories', BASE);
    await subscribe(store, 'u_a', DAILY, 'soft_daily', BASE);

    served = [status(2), status(1)];
    await runSourceNow(env, CAT, 'cat_calories');
    await runSourceNow(env, DAILY, 'soft_daily');
    const shared = (await postFor(1))!;

    // #貓 edited off post 1 (the read still reaches back past it, to 0);
    // #日常 still has it.
    served = [status(2), status(0)];
    const summary = await runSourceNow(env, CAT, 'cat_calories');

    expect(summary.withdrawn).toBe(0);
    expect(await getPost(store, shared.id)).not.toBeNull();
    expect((await listSourcePosts(store, sourceId(CAT), 10)).postIds).not.toContain(shared.id);
    expect((await listSourcePosts(store, sourceId(DAILY), 10)).postIds).toContain(shared.id);
  });
});
