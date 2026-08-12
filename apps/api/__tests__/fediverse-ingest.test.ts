import { POST_MAX_LENGTH, sourceId } from '@repo/core';
import { afterEach, describe, expect, test } from 'bun:test';
import type { Env } from '../src/env';
import { runSourceNow } from '../src/fediverse/bootstrap';
import { ingestNote, remoteAuthorId, type RemoteNote } from '../src/fediverse/ingest';
import { listSourcePosts } from '../src/storage/sources';
import { createFakeStore } from './fake-d1';

const BASE: RemoteNote = {
  objectId: 'https://mastodon.social/users/someone/statuses/1',
  url: 'https://mastodon.social/@someone/1',
  handle: '@someone@mastodon.social',
  host: 'mastodon.social',
  text: '今天的滷味很軟爛，很好',
  topics: ['宵夜'],
  images: [],
  createdAt: Date.parse('2026-08-02T06:00:00Z'),
};

const note = (overrides: Partial<RemoteNote> = {}): RemoteNote => ({
  ...BASE,
  ...overrides,
});

/** Already through `attachments.ts` by the time ingest sees one. */
const PHOTO = {
  url: 'https://files.mastodon.social/media/small/photo.jpg',
  width: 460,
  height: 345,
  alt: '一碗滷味',
  blurhash: 'UFBWY6o8~qfhTKR:WCqk',
};

/** Hot enough that only 暴力模式 lets it in. Same text as the refusal test. */
const HOT = '又是那些覺青在認知作戰，一群垃圾';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('ingestNote', () => {
  test('imports a calm post untouched and marks it as not softened', () => {
    const result = ingestNote(note(), 'food_treaty');
    if (!result.ok) throw new Error('expected the note to be imported');

    expect(result.post.text).toBe(BASE.text);
    expect(result.post.softenedBy).toBe('none');
    expect(result.post.category).toBe('food_treaty');
  });

  test('refuses to import a fight rather than cooling it and reposting it', () => {
    const result = ingestNote(note({ text: '又是那些覺青在認知作戰，一群垃圾' }), 'soft_daily');
    expect(result).toEqual({ ok: false, reason: 'too_hot' });
  });

  test('cools a warm post but always keeps the author’s real words', () => {
    const original = '這家店到底在排什麼？吃起來超難吃根本盤子！！！';
    const result = ingestNote(note({ text: original }), 'food_treaty');
    if (!result.ok) throw new Error('expected the note to be imported');

    expect(result.post.text).not.toBe(original);
    expect(result.post.originalText).toBe(original);
    expect(result.post.softenedBy).toBe('rules');
  });

  test('keeps the original even when nothing was changed — this is not our writing', () => {
    const result = ingestNote(note(), 'food_treaty');
    if (!result.ok) throw new Error('expected the note to be imported');
    expect(result.post.originalText).toBe(BASE.text);
  });

  test('always carries the canonical link and handle', () => {
    const result = ingestNote(note(), 'food_treaty');
    if (!result.ok) throw new Error('expected the note to be imported');

    expect(result.post.remote).toEqual({
      objectId: BASE.objectId,
      handle: '@someone@mastodon.social',
      host: 'mastodon.social',
      url: BASE.url,
    });
  });

  test('an over-long post is visibly truncated, with the full text still kept', () => {
    const long = '軟'.repeat(POST_MAX_LENGTH + 50);
    const result = ingestNote(note({ text: long }), 'soft_daily');
    if (!result.ok) throw new Error('expected the note to be imported');

    expect([...result.post.text].length).toBeLessThanOrEqual(POST_MAX_LENGTH);
    expect(result.post.text.endsWith('…')).toBe(true);
    expect(result.post.originalText).toBe(long);
  });

  test('an empty note is skipped', () => {
    expect(ingestNote(note({ text: '   ' }), 'soft_daily')).toEqual({
      ok: false,
      reason: 'empty',
    });
  });

  test('remote tags are validated like local ones', () => {
    const result = ingestNote(note({ topics: ['宵夜', '認知作戰', 'a b'] }), 'food_treaty');
    if (!result.ok) throw new Error('expected the note to be imported');
    expect(result.post.topics).toEqual(['宵夜']);
  });

  test('one remote poster is one author id, so the ranker rotates them properly', () => {
    expect(remoteAuthorId('@someone@mastodon.social')).toBe('remote:@someone@mastodon.social');
    expect(remoteAuthorId('@someone@mastodon.social')).not.toBe(
      remoteAuthorId('@other@mastodon.social')
    );
  });

  test('a missing timestamp does not produce an invalid createdAt', () => {
    const result = ingestNote(note({ createdAt: Number.NaN }), 'soft_daily');
    if (!result.ok) throw new Error('expected the note to be imported');
    expect(Number.isFinite(result.post.createdAt)).toBe(true);
  });

  /**
   * The softener rewrites Chinese sentences. It has no opinion about a
   * photograph, so a cooled post's picture is the same picture — carried across
   * unchanged rather than dropped for being unverifiable.
   */
  test('pictures survive the cooler, which never had anything to say about them', () => {
    const result = ingestNote(note({ text: '這種事真的很爛，全部都一樣', images: [PHOTO] }), 'soft_daily');
    if (!result.ok) throw new Error('expected the note to be imported');

    expect(result.post.softenedBy).not.toBe('none');
    expect(result.post.text).not.toBe(result.post.originalText);
    expect(result.post.images).toEqual([PHOTO]);
  });

  test('a 暴力模式 import keeps its pictures too', () => {
    const result = ingestNote(note({ text: HOT, images: [PHOTO] }), 'soft_daily', {
      allowRaw: true,
    });
    if (!result.ok) throw new Error('expected the note to be imported raw');

    expect(result.post.raw).toBe(true);
    expect(result.post.images).toEqual([PHOTO]);
  });

  test('a post with no attachments carries an empty list, not undefined', () => {
    const result = ingestNote(note(), 'soft_daily');
    if (!result.ok) throw new Error('expected the note to be imported');
    expect(result.post.images).toEqual([]);
  });
});

describe('source acquisition provenance', () => {
  test('a duplicate remote object records the later source before ingest skips it', async () => {
    const store = createFakeStore();
    const first = { kind: 'tag', host: 'klog.tw', tag: '貓' } as const;
    const later = { kind: 'tag', host: 'klog.tw', tag: '日常' } as const;
    const status = {
      uri: BASE.objectId,
      url: BASE.url,
      content: BASE.text,
      created_at: new Date(BASE.createdAt).toISOString(),
      visibility: 'public',
      account: { acct: 'someone' },
      tags: [],
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify([status]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const env: Env = {
      XREND_BUCKET: store.bucket,
      XREND_DB: store.db,
      SESSION_SECRET: 'test-secret',
    };

    const imported = await runSourceNow(env, first, 'cat_calories');
    const duplicate = await runSourceNow(env, later, 'soft_daily');

    expect(imported.imported).toBe(1);
    expect(duplicate.imported).toBe(0);
    expect(duplicate.skipped.already_ingested).toBe(1);
    const firstPosts = await listSourcePosts(store, sourceId(first), 10);
    const laterPosts = await listSourcePosts(store, sourceId(later), 10);
    expect(firstPosts.postIds).toHaveLength(1);
    expect(laterPosts.postIds).toEqual(firstPosts.postIds);
  });
});
