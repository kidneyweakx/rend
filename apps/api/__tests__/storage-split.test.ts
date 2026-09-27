// The D1/R2 split itself: what is supposed to be free, and what is supposed to
// be bounded.
//
// Two properties, and both are the point of the whole move:
//
//   1. Reading a page of posts touches R2 zero times. The bodies are cached on
//      the rows, so the archive is only for what fell out of the window.
//   2. What the rows cache is bounded twice over — by age, and by a hard row
//      count. The second one is the brake that matters: the federated ingest's
//      volume is decided by other people's servers, and D1 has a ceiling.

import { analyzeHeat } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { feedRoutes } from '../src/routes/feed';
import { issueToken } from '../src/session';
import { blockUser } from '../src/storage/moderation';
import { setReaction } from '../src/storage/reactions';
import { createUser } from '../src/storage/users';
import {
  TEXT_WINDOW_DAYS,
  createPostId,
  evictColdBodies,
  getPost,
  getPosts,
  getPostsForViewer,
  hidePost,
  listCandidates,
  putPost,
  type StoredPost,
} from '../src/storage/posts';
import type { Store } from '../src/storage/store';
import { createFakeD1 } from './fake-d1';
import { createFakeBucket } from './fake-bucket';

const NOW = Date.parse('2026-08-04T06:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

/** A federated picture, hotlinked. Nothing xrend stores — see `attachments.ts`. */
const IMAGE = {
  url: 'https://files.klog.tw/media/small/photo.jpg',
  width: 460,
  height: 345,
  alt: '一碗滷肉飯',
  blurhash: 'UFBWY6o8~qfhTKR:WCqk',
} as const;

/** Counts what actually reached the bucket, so "zero reads" can be asserted. */
function countingStore(): Store & { reads: () => number; writes: () => number } {
  const bucket = createFakeBucket();
  let reads = 0;
  let writes = 0;

  const counted = new Proxy(bucket, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (property === 'get' || property === 'head' || property === 'list') reads += 1;
        if (property === 'put' || property === 'delete') writes += 1;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });

  return { db: createFakeD1(), bucket: counted, reads: () => reads, writes: () => writes };
}

let store: ReturnType<typeof countingStore>;

function draft(createdAt: number, overrides: Partial<StoredPost> = {}): StoredPost {
  const text = '便當裡的茄子今天很軟爛';
  return {
    id: createPostId(createdAt),
    authorId: 'u_me',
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
}

async function write(createdAt: number, overrides: Partial<StoredPost> = {}): Promise<StoredPost> {
  const post = draft(createdAt, overrides);
  await putPost(store, post);
  return post;
}

beforeEach(() => {
  store = countingStore();
});

describe('reading a page of posts', () => {
  /**
   * The headline number from spec.md §1: a feed page used to cost 22 R2 Class A
   * operations — one `list()` for the candidates, one for the viewer's block
   * list, and twenty more, one per post, purely to count three reactions.
   *
   * This is the whole route, not just the storage calls, because that is the
   * number that shows up on the bill. The feed is a candidate sync now — the
   * server-ranked `GET /v1/feed` is gone — and the guarantee moved with it.
   */
  test('a whole candidate sync costs no R2 operations at all', async () => {
    await createUser(store, NOW, 'u_me');
    // The route uses the real server clock to enforce night-snack mode. Keep
    // this storage-cost fixture eligible in both day and night so the test is
    // about R2 access, not the time at which the suite happens to run.
    const posts = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        write(NOW - i * 60_000, { category: 'food_treaty' })
      )
    );
    await setReaction(store, posts[0]!.id, 'u_me', 'sip');
    await blockUser(store, 'u_me', 'u_nobody', NOW);
    const before = { reads: store.reads(), writes: store.writes() };

    const app = new Hono<AppBindings>().route('/v1/feed', feedRoutes);
    const token = await issueToken('test-secret', 'u_me', 0);
    const response = await app.request(
      '/v1/feed/candidates',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ need: { explore: 20 } }),
      },
      { XREND_BUCKET: store.bucket, XREND_DB: store.db, SESSION_SECRET: 'test-secret' } as Env
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { candidates: { post: { id: string } }[] };
    expect(body.candidates).toHaveLength(posts.length);

    expect(store.reads()).toBe(before.reads);
    // Nothing wrote either — serving a read must not touch the archive in
    // either direction.
    expect(store.writes()).toBe(before.writes);
  });

  /**
   * The same guarantee, once posts carry pictures.
   *
   * This is the reason `images_json` is a column rather than a field in the R2
   * body — the body would have been free to write, and would have cost one GET
   * per card to read. A feed of image posts is where that would have hurt most.
   */
  test('a page of posts with pictures still costs no R2 operations', async () => {
    const second = { ...IMAGE, url: `${IMAGE.url}?2`, alt: null, blurhash: null };
    const posts = await Promise.all(
      Array.from({ length: 20 }, (_, i) => write(NOW - i * 60_000, { images: [IMAGE, second] }))
    );
    const before = store.reads();

    const page = await getPosts(
      store,
      posts.map((post) => post.id)
    );

    expect(store.reads()).toBe(before);
    // Both round-tripped through the column whole, nulls included — a picture
    // whose dimensions or alt text never arrived must not come back with
    // invented ones.
    expect(page[0]?.images).toEqual([IMAGE, second]);
  });

  test('the two storage calls behind it are the whole cost', async () => {
    const posts = await Promise.all(Array.from({ length: 20 }, (_, i) => write(NOW - i * 60_000)));
    const before = store.reads();

    const window = await listCandidates(store, 120, undefined, { viewerId: 'u_me' });
    const page = await getPostsForViewer(
      store,
      window.candidates.map((candidate) => candidate.id),
      'u_me'
    );

    expect(page).toHaveLength(posts.length);
    expect(store.reads()).toBe(before);
  });

  test('carries the counts and the viewer’s own reaction', async () => {
    const post = await write(NOW);
    await setReaction(store, post.id, 'u_me', 'melt');
    await setReaction(store, post.id, 'u_them', 'melt');
    await setReaction(store, post.id, 'u_third', 'drift');

    const [entry] = await getPostsForViewer(store, [post.id], 'u_me');

    expect(entry?.reactions.counts).toEqual({ sip: 0, melt: 2, drift: 1 });
    expect(entry?.reactions.viewer).toBe('melt');
  });

  test('a guest sees the counts but owns none of them', async () => {
    const post = await write(NOW);
    await setReaction(store, post.id, 'u_them', 'sip');

    const [entry] = await getPostsForViewer(store, [post.id], null);

    expect(entry?.reactions.counts.sip).toBe(1);
    expect(entry?.reactions.viewer).toBeNull();
  });

  test('a post nobody reacted to reports three zeros, not nothing', async () => {
    const post = await write(NOW);

    const [entry] = await getPostsForViewer(store, [post.id], 'u_me');

    expect(entry?.reactions).toEqual({ counts: { sip: 0, melt: 0, drift: 0 }, viewer: null });
  });

  test('a public detail read rechecks hidden, raw and blocked state atomically', async () => {
    const visible = await write(NOW);
    const hidden = await write(NOW - 1000);
    const raw = await write(NOW - 2000, { raw: true });
    const blocked = await write(NOW - 3000, { authorId: 'u_blocked' });
    await hidePost(store, hidden, NOW + 1000);
    await blockUser(store, 'u_me', 'u_blocked', NOW);

    const page = await getPostsForViewer(
      store,
      [visible.id, hidden.id, raw.id, blocked.id],
      'u_me',
      { publicView: true }
    );

    expect(page.map((entry) => entry.post.id)).toEqual([visible.id]);
  });

  test('a public detail read includes raw only for an opted-in viewer', async () => {
    const raw = await write(NOW, { raw: true });

    const page = await getPostsForViewer(store, [raw.id], 'u_me', {
      publicView: true,
      includeRaw: true,
    });

    expect(page.map((entry) => entry.post.id)).toEqual([raw.id]);
  });

  /**
   * Reacting twice is the same row written twice. There is no counter to
   * double-increment, which is the reason the counts are aggregated off these
   * rows rather than cached beside them.
   */
  test('reacting twice counts once', async () => {
    const post = await write(NOW);
    await setReaction(store, post.id, 'u_me', 'sip');
    await setReaction(store, post.id, 'u_me', 'sip');
    await setReaction(store, post.id, 'u_me', 'drift');

    const [entry] = await getPostsForViewer(store, [post.id], 'u_me');

    expect(entry?.reactions.counts).toEqual({ sip: 0, melt: 0, drift: 1 });
  });

  test('falls back to the archive only once the body was evicted', async () => {
    const post = await write(NOW - (TEXT_WINDOW_DAYS + 1) * DAY);
    await evictColdBodies(store, NOW);
    const before = store.reads();

    const [read] = await getPosts(store, [post.id]);

    expect(read?.text).toBe(post.text);
    expect(store.reads()).toBe(before + 1);
  });

  test('returns the ranked order, not the row order', async () => {
    const first = await write(NOW - 1000);
    const second = await write(NOW - 2000);
    const third = await write(NOW - 3000);

    const asked = [third.id, first.id, second.id];
    expect((await getPosts(store, asked)).map((post) => post.id)).toEqual(asked);
  });
});

describe('the hot window', () => {
  test('evicts bodies older than the age gate and keeps the rows', async () => {
    const old = await write(NOW - (TEXT_WINDOW_DAYS + 1) * DAY);
    const recent = await write(NOW - DAY);

    const evicted = await evictColdBodies(store, NOW);

    expect(evicted).toBe(1);
    // The row is the index. Evicting it would unpublish the post rather than
    // archive it, so both are still candidates.
    const ids = (await listCandidates(store, 10)).candidates.map((c) => c.id);
    expect(ids).toEqual([recent.id, old.id]);

    const rows = await store.db
      .prepare('SELECT id FROM posts WHERE text IS NULL')
      .all<{ id: string }>();
    expect(rows.results.map((row) => row.id)).toEqual([old.id]);
  });

  /**
   * The gate that exists for the ingest specifically. A time window alone would
   * let one busy hashtag fill a capped database well inside its own age limit.
   */
  test('evicts by row count even when everything is new', async () => {
    const posts = await Promise.all(Array.from({ length: 5 }, (_, i) => write(NOW - i * 1000)));

    const evicted = await evictColdBodies(store, NOW, { windowRows: 2 });

    expect(evicted).toBe(3);
    // Oldest first: the two newest keep their bodies.
    const kept = await store.db
      .prepare('SELECT id FROM posts WHERE text IS NOT NULL ORDER BY id')
      .all<{ id: string }>();
    expect(kept.results.map((row) => row.id)).toEqual([posts[0]!.id, posts[1]!.id]);
  });

  test('an evicted post still reads back whole', async () => {
    const post = await write(NOW, { originalText: '便當裡的茄子有夠爛' });
    await evictColdBodies(store, NOW, { windowRows: 0 });

    const read = await getPost(store, post.id);

    expect(read?.text).toBe(post.text);
    expect(read?.originalText).toBe(post.originalText);
    // Moderation state comes off the row, never the archive — so an eviction
    // cannot resurrect a hidden post as a visible one.
    expect(read?.hiddenAt).toBeNull();
  });

  test('is idempotent, so a cron that runs twice changes nothing the second time', async () => {
    await write(NOW - (TEXT_WINDOW_DAYS + 1) * DAY);

    expect(await evictColdBodies(store, NOW)).toBe(1);
    expect(await evictColdBodies(store, NOW)).toBe(0);
  });

  /**
   * Image URLs are not content, they are a reference — so unlike `text` they
   * have no archive to be read back from, and the sweep must leave them alone.
   *
   * Clearing them would make drawing an old card require an R2 GET for something
   * that fits in a few hundred bytes on the row, which is the regression this
   * whole file exists to prevent.
   */
  test('eviction does not take the image URLs with it', async () => {
    const post = await write(NOW, { images: [IMAGE] });
    await evictColdBodies(store, NOW, { windowRows: 0 });
    const before = store.reads();

    const read = await getPost(store, post.id);

    expect(read?.images).toEqual([IMAGE]);
    // One read, for the evicted body. Not two — the pictures came off the row.
    expect(store.reads()).toBe(before + 1);
  });
});

describe('the candidate cursor', () => {
  test('pages through without repeating or skipping', async () => {
    const posts = await Promise.all(Array.from({ length: 5 }, (_, i) => write(NOW - i * 60_000)));

    const first = await listCandidates(store, 2);
    expect(first.candidates.map((c) => c.id)).toEqual([posts[0]!.id, posts[1]!.id]);
    expect(first.nextCursor).toBe(posts[1]!.id);

    const second = await listCandidates(store, 2, first.nextCursor ?? undefined);
    expect(second.candidates.map((c) => c.id)).toEqual([posts[2]!.id, posts[3]!.id]);

    const third = await listCandidates(store, 2, second.nextCursor ?? undefined);
    expect(third.candidates.map((c) => c.id)).toEqual([posts[4]!.id]);
    // A short page means the archive ran out, not that a scan budget did.
    expect(third.nextCursor).toBeNull();
  });

  test('drops hidden posts, and uncooled ones unless they are asked for', async () => {
    const plain = await write(NOW);
    const uncooled = await write(NOW - 1000, { raw: true });
    await write(NOW - 2000, { hiddenAt: NOW });

    expect((await listCandidates(store, 10)).candidates.map((c) => c.id)).toEqual([plain.id]);
    expect(
      (await listCandidates(store, 10, undefined, { includeRaw: true })).candidates.map((c) => c.id)
    ).toEqual([plain.id, uncooled.id]);
  });
});
