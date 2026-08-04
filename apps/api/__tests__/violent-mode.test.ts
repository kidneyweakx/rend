// 暴力模式 — reading the fediverse uncooled.
//
// The property under test is containment. Uncooled posts exist in the same
// bucket as everything else, so the only thing keeping them off a normal
// account's screen is that every read path filters them. A regression here is
// not a cosmetic bug: it shows somebody the exact content the whole product
// exists to not show them.
//
// The filter is default-deny on purpose, and these tests pin that down: a caller
// that forgets to opt in gets *less*, never more.

import { analyzeHeat, soften } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { ingestNote } from '../src/fediverse/ingest';
import type { RemoteNote } from '../src/fediverse/ingest';
import { countRawPosts, listCandidates, putPost, type StoredPost } from '../src/storage/posts';
import { linkTopics, listTopicPosts } from '../src/storage/topics';
import { anyViolentMode, createUser, getUser, setViolentMode } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-04T06:00:00Z');

/** Genuinely hot: the cooler refuses this outright under normal rules. */
const HOT = '你484白癡啊 這種垃圾言論根本就是塔綠班的認知作戰！！！';
const CALM = '今天的便當有滷蛋，很不錯';

let bucket: ReturnType<typeof createFakeBucket>;

beforeEach(() => {
  bucket = createFakeBucket();
});

function note(text: string): RemoteNote {
  return {
    objectId: `https://klog.tw/objects/${encodeURIComponent(text)}`,
    url: `https://klog.tw/@someone/${encodeURIComponent(text)}`,
    handle: '@someone@klog.tw',
    host: 'klog.tw',
    text,
    topics: ['日常'],
    createdAt: NOW,
  };
}

describe('the fixture', () => {
  test('is actually hot, so the rest of these tests mean something', () => {
    expect(analyzeHeat(HOT).level).toBe('hot');
    expect(analyzeHeat(CALM).level).not.toBe('hot');
  });
});

describe('ingest', () => {
  test('still refuses a hot post when nobody asked for 暴力模式', () => {
    const result = ingestNote(note(HOT), 'soft_daily');
    expect(result).toEqual({ ok: false, reason: 'too_hot' });
  });

  test('takes it uncooled when allowRaw, and says so', () => {
    const result = ingestNote(note(HOT), 'soft_daily', { allowRaw: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.post.raw).toBe(true);
    // Uncooled means uncooled: the text is what the author wrote, and
    // `softenedBy` does not claim a rewrite that never happened (rule 8).
    expect(result.post.text).toBe(HOT);
    expect(result.post.softenedBy).toBe('none');
    expect(result.post.heat.level).toBe('hot');
    // The original stays reachable, same as every other federated post.
    expect(result.post.originalText).toBe(HOT);
  });

  test('does not mark a calm post raw just because the mode is on', () => {
    // 暴力模式 widens what comes in; it does not relabel what already fit.
    const result = ingestNote(note(CALM), 'soft_daily', { allowRaw: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.post.raw).toBeUndefined();
    expect(result.post.text).toBe(soften(CALM).text);
  });
});

describe('the feed filter', () => {
  async function seed(): Promise<{ raw: StoredPost; normal: StoredPost }> {
    const rawResult = ingestNote(note(HOT), 'soft_daily', { allowRaw: true });
    const normalResult = ingestNote(note(CALM), 'soft_daily');
    if (!rawResult.ok || !normalResult.ok) throw new Error('fixture');

    await putPost(bucket, rawResult.post);
    await putPost(bucket, normalResult.post);
    for (const post of [rawResult.post, normalResult.post]) {
      await linkTopics(bucket, post.id, ['日常'], {
        heat: post.heat.score,
        category: post.category,
        createdAt: post.createdAt,
        raw: post.raw,
      });
    }
    return { raw: rawResult.post, normal: normalResult.post };
  }

  test('hides uncooled posts by default', async () => {
    const { raw, normal } = await seed();
    const ids = (await listCandidates(bucket, 50)).candidates.map((c) => c.id);

    expect(ids).toContain(normal.id);
    expect(ids).not.toContain(raw.id);
  });

  test('shows them only when explicitly asked', async () => {
    const { raw } = await seed();
    const ids = (await listCandidates(bucket, 50, undefined, { includeRaw: true })).candidates.map(
      (c) => c.id
    );
    expect(ids).toContain(raw.id);
  });

  test('covers topic pages too', async () => {
    // Without the flag on the topic link, an uncooled post would be hidden from
    // the feed and reachable through any tag it happened to carry.
    const { raw, normal } = await seed();

    const closed = await listTopicPosts(bucket, '日常', 50);
    expect(closed.postIds).toContain(normal.id);
    expect(closed.postIds).not.toContain(raw.id);

    const open = await listTopicPosts(bucket, '日常', 50, undefined, { includeRaw: true });
    expect(open.postIds).toContain(raw.id);
  });

  test('counts what is there, honestly', async () => {
    await seed();
    expect(await countRawPosts(bucket)).toBe(1);
  });
});

describe('the account flag', () => {
  test('defaults off for a record written before the mode existed', async () => {
    await createUser(bucket, NOW, 'u_a');
    expect((await getUser(bucket, 'u_a'))?.violentMode).toBe(false);
  });

  test('drives the ingest-side switch through the registry', async () => {
    await createUser(bucket, NOW, 'u_a');
    // The cron asks this once per round instead of scanning every account.
    expect(await anyViolentMode(bucket)).toBe(false);

    await setViolentMode(bucket, 'u_a', true);
    expect((await getUser(bucket, 'u_a'))?.violentMode).toBe(true);
    expect(await anyViolentMode(bucket)).toBe(true);

    await setViolentMode(bucket, 'u_a', false);
    expect(await anyViolentMode(bucket)).toBe(false);
  });
});
