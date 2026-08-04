import { analyzeHeat, SearchResponseSchema } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings, Env } from '../src/env';
import { searchRoutes } from '../src/routes/search';
import { createPostId, putPost, type StoredPost } from '../src/storage/posts';
import { createFakeStore } from './fake-d1';

const NOW = Date.parse('2026-08-04T06:00:00Z');

let store: ReturnType<typeof createFakeStore>;

beforeEach(() => {
  store = createFakeStore();
});

function app(): Hono<AppBindings> {
  return new Hono<AppBindings>().route('/v1/search', searchRoutes);
}

function env(): Env {
  return {
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET: 'test-secret',
  } as Env;
}

async function write(text: string, createdAt: number, overrides: Partial<StoredPost> = {}) {
  const post: StoredPost = {
    id: createPostId(createdAt),
    authorId: 'u_author',
    text,
    originalText: null,
    category: 'soft_daily',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt,
    topics: [],
    remote: null,
    ...overrides,
  };
  await putPost(store, post);
  return post;
}

async function search(query: string) {
  const response = await app().request(`/v1/search?q=${encodeURIComponent(query)}`, {}, env());
  expect(response.status).toBe(200);
  return v.parse(SearchResponseSchema, await response.json());
}

describe('D1 hot-window search', () => {
  test('searches past the old 150-post scan and reports the time boundary', async () => {
    const oldest = await write('藏在熱窗底下的水豚', NOW - 150 * 1000);
    for (let index = 149; index >= 0; index -= 1) {
      await write(`第 ${index} 則普通貼文`, NOW - index * 1000);
    }

    const result = await search('水豚');

    expect(result.posts.map((post) => post.id)).toEqual([oldest.id]);
    expect(result.coveredSince).toBe(oldest.createdAt);
    expect(result).not.toHaveProperty('scanned');
    expect(result).not.toHaveProperty('scanTruncated');
  });

  test('treats SQL wildcard characters as the literal query the person typed', async () => {
    const literal = await write('今天完成 100%_真的', NOW);
    await write('今天完成 100 分', NOW - 1000);

    const result = await search('100%_');

    expect(result.posts.map((post) => post.id)).toEqual([literal.id]);
  });

  test('still finds the original words after the stored copy was cooled', async () => {
    const post = await write('大家先休息一下', NOW, { originalText: '原本那句火大的話' });

    expect((await search('火大')).posts.map((entry) => entry.id)).toEqual([post.id]);
  });
});
