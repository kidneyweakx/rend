// Candidate supply: what the server owes a client that does its own ranking.
//
// Three properties, and each one is a cost or a lie if it breaks.
//
//   1. Zero R2 reads, guaranteed by the `text IS NOT NULL` predicate rather
//      than by the test data happening to be fresh. The lanes page backwards
//      through one source at a time, so "page one is always inside the hot
//      window" — the reason the old feed was free — stops being true.
//   2. Bounded scans, not a result-row proxy. Cloudflare bills rows the planner
//      visits; the fake can only count rows returned. Sparse/filter fixtures
//      and EXPLAIN structure prove the 8×/320 inspection boundary.
//   3. Invalidations arrive with the candidates, from the same statement. A
//      hide, a block or a delete that turns up in a second round trip turns up
//      after the client already ranked the post it invalidates.

import { CANDIDATE_INVALIDATIONS_MAX, analyzeHeat } from '@repo/core';
import type { CandidateLane } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import { blockUser } from '../src/storage/moderation';
import {
  TEXT_WINDOW_DAYS,
  createPostId,
  deletePost,
  evictColdBodies,
  getPostsForViewer,
  hidePost,
  hotWindowSince,
  listCandidateLanes,
  putPost,
  type CandidateRequest,
  type StoredPost,
} from '../src/storage/posts';
import { subscribe } from '../src/storage/sources';
import type { Store } from '../src/storage/store';
import { createUser } from '../src/storage/users';
import { createFakeBucket } from './fake-bucket';
import { createFakeD1, type CountingD1 } from './fake-d1';

const NOW = Date.parse('2026-08-05T06:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const ACTOR = 'actor:matters.town:hi176';
const TAG = 'tag:klog.tw:%E8%B2%93';
const PRESET = 'tag:social.slat.org:%E7%94%9C%E9%BB%9E';

/**
 * The same counting bucket `storage-split.test.ts` uses, paired with the row
 * meter on the D1 fake. Between them the two halves of the bill are visible.
 */
function countingStore(): Store & {
  db: CountingD1;
  reads: () => number;
  writes: () => number;
} {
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

  return {
    db: createFakeD1(),
    bucket: counted,
    reads: () => reads,
    writes: () => writes,
  };
}

let store: ReturnType<typeof countingStore>;

function draft(createdAt: number, overrides: Partial<StoredPost> = {}): StoredPost {
  const text = '便當裡的茄子今天很軟爛';
  return {
    id: createPostId(createdAt),
    authorId: 'u_them',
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

function ask(overrides: Partial<CandidateRequest> = {}): CandidateRequest {
  return {
    viewerId: 'u_me',
    now: NOW,
    mode: 'normal',
    need: { following: 10, channels: 10, explore: 10 },
    ...overrides,
  };
}

function ids(
  supply: { lanes: Record<CandidateLane, { candidates: { id: string }[] }> },
  lane: CandidateLane
) {
  return supply.lanes[lane].candidates.map((candidate) => candidate.id);
}

/** A viewer with one actor subscription and one tag subscription. */
async function subscribedViewer(): Promise<void> {
  await createUser(store, NOW, 'u_me');
  await subscribe(
    store,
    'u_me',
    { kind: 'actor', host: 'matters.town', user: 'hi176' },
    'soft_daily',
    NOW
  );
  await subscribe(store, 'u_me', { kind: 'tag', host: 'klog.tw', tag: '貓' }, 'cat_calories', NOW);
}

beforeEach(() => {
  store = countingStore();
});

describe('R2 stays out of it', () => {
  /**
   * The structural claim. Half these rows have no body at all, and they are in
   * the middle of the id range rather than off the end of it, so a lane that
   * merely stopped early would still have walked into one.
   */
  test('a row whose body was evicted is skipped, not fetched back', async () => {
    await subscribedViewer();
    const fresh = await Promise.all(
      Array.from({ length: 4 }, (_, i) => write(NOW - i * 60_000, { sourceId: ACTOR }))
    );
    const cold = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        write(NOW - (TEXT_WINDOW_DAYS + 1) * DAY - i * 60_000, {
          sourceId: ACTOR,
        })
      )
    );
    await evictColdBodies(store, NOW);
    const before = store.reads();

    const supply = await listCandidateLanes(store, ask());

    expect(ids(supply, 'following')).toEqual(fresh.map((post) => post.id));
    for (const post of cold) expect(ids(supply, 'following')).not.toContain(post.id);
    expect(store.reads()).toBe(before);
  });

  test('the body fetch that follows cannot reach the archive either', async () => {
    await subscribedViewer();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => write(NOW - i * 60_000, { sourceId: ACTOR }))
    );
    await write(NOW - (TEXT_WINDOW_DAYS + 1) * DAY, { sourceId: ACTOR });
    await evictColdBodies(store, NOW);
    const before = { reads: store.reads(), writes: store.writes() };

    const supply = await listCandidateLanes(store, ask());
    const page = await getPostsForViewer(store, ids(supply, 'following'), 'u_me', {
      publicView: true,
    });

    // The reads assertion comes first on purpose: it is the claim. A lane that
    // let the bodyless row through would send `resolve()` to the archive for
    // it, and the page would then be *longer*, not shorter.
    expect(store.reads()).toBe(before.reads);
    expect(store.writes()).toBe(before.writes);
    expect(page).toHaveLength(6);
  });

  /**
   * The predicate, isolated from the window. Eviction by row count leaves
   * bodyless rows that are days old, not months — so nothing about this passes
   * because the data was stale.
   */
  test('a lane paging into the window edge reports exhausted rather than a cursor', async () => {
    const posts = await Promise.all(Array.from({ length: 6 }, (_, i) => write(NOW - i * 60_000)));
    await evictColdBodies(store, NOW, { windowRows: 3 });

    const supply = await listCandidateLanes(store, ask({ viewerId: null }));

    expect(ids(supply, 'explore')).toEqual(posts.slice(0, 3).map((post) => post.id));
    expect(supply.lanes.explore.exhausted).toBe(true);
    expect(supply.lanes.explore.nextCursor).toBeNull();
    expect(store.reads()).toBe(0);
  });
});

describe('the bounded scan budget', () => {
  test('a sparse source returns a short unexhausted page and advances by the inspected window', async () => {
    await subscribedViewer();
    const unrelated = await Promise.all(
      Array.from({ length: 8 }, (_, i) => write(NOW - i * 60_000))
    );
    const sparse = await write(NOW - 8 * 60_000, { sourceId: ACTOR });

    const first = await listCandidateLanes(
      store,
      ask({ need: { following: 1, channels: 0, explore: 0 } })
    );

    expect(ids(first, 'following')).toEqual([]);
    expect(first.lanes.following.exhausted).toBe(false);
    expect(first.lanes.following.nextCursor).toBe(unrelated.at(-1)!.id);

    const second = await listCandidateLanes(
      store,
      ask({
        need: { following: 1, channels: 0, explore: 0 },
        cursors: { following: first.lanes.following.nextCursor },
      })
    );
    expect(ids(second, 'following')).toEqual([sparse.id]);
  });

  test('blocked Explore posts cannot make the index scan unbounded', async () => {
    await createUser(store, NOW, 'u_me');
    await blockUser(store, 'u_me', 'u_blocked', NOW);
    const blocked = await Promise.all(
      Array.from({ length: 8 }, (_, i) => write(NOW - i * 60_000, { authorId: 'u_blocked' }))
    );
    const visible = await write(NOW - 8 * 60_000, { authorId: 'u_visible' });

    const first = await listCandidateLanes(
      store,
      ask({ need: { following: 0, channels: 0, explore: 1 } })
    );
    expect(ids(first, 'explore')).toEqual([]);
    expect(first.lanes.explore.exhausted).toBe(false);
    expect(first.lanes.explore.nextCursor).toBe(blocked.at(-1)!.id);

    const second = await listCandidateLanes(
      store,
      ask({
        need: { following: 0, channels: 0, explore: 1 },
        cursors: { explore: first.lanes.explore.nextCursor },
      })
    );
    expect(ids(second, 'explore')).toEqual([visible.id]);
  });

  test('night mode advances across a bounded non-food window instead of scanning through it', async () => {
    const daytime = await Promise.all(
      Array.from({ length: 8 }, (_, i) => write(NOW - i * 60_000, { category: 'soft_daily' }))
    );
    const snack = await write(NOW - 8 * 60_000, { category: 'food_treaty' });

    const first = await listCandidateLanes(
      store,
      ask({
        viewerId: null,
        mode: 'night_snack',
        need: { following: 0, channels: 0, explore: 1 },
      })
    );
    expect(ids(first, 'explore')).toEqual([]);
    expect(first.lanes.explore.exhausted).toBe(false);
    expect(first.lanes.explore.nextCursor).toBe(daytime.at(-1)!.id);

    const second = await listCandidateLanes(
      store,
      ask({
        viewerId: null,
        mode: 'night_snack',
        need: { following: 0, channels: 0, explore: 1 },
        cursors: { explore: first.lanes.explore.nextCursor },
      })
    );
    expect(ids(second, 'explore')).toEqual([snack.id]);
  });

  test('a filtered lane never inspects more than the hard 320-post window', async () => {
    await subscribedViewer();
    const unrelated = await Promise.all(
      Array.from({ length: 320 }, (_, i) => write(NOW - i * 1_000))
    );
    const sparse = await write(NOW - 320 * 1_000, { sourceId: ACTOR });

    const first = await listCandidateLanes(
      store,
      ask({ need: { following: 40, channels: 0, explore: 0 } })
    );
    expect(ids(first, 'following')).toEqual([]);
    expect(first.lanes.following.exhausted).toBe(false);
    expect(first.lanes.following.nextCursor).toBe(unrelated.at(-1)!.id);

    const second = await listCandidateLanes(
      store,
      ask({
        need: { following: 40, channels: 0, explore: 0 },
        cursors: { following: first.lanes.following.nextCursor },
      })
    );
    expect(ids(second, 'following')).toEqual([sparse.id]);
    expect(second.lanes.following.exhausted).toBe(true);
  });

  test('a signed-in account with no matching source set exhausts without walking posts', async () => {
    await createUser(store, NOW, 'u_me');
    await Promise.all(Array.from({ length: 20 }, (_, i) => write(NOW - i * 60_000)));

    const supply = await listCandidateLanes(
      store,
      ask({ need: { following: 10, channels: 10, explore: 0 } })
    );

    expect(supply.lanes.following).toMatchObject({
      candidates: [],
      nextCursor: null,
      exhausted: true,
    });
    expect(supply.lanes.channels).toMatchObject({
      candidates: [],
      nextCursor: null,
      exhausted: true,
    });
  });

  /** Result-row accounting only; the sparse fixtures above test inspection. */
  test('a sync returns only selected paths and its explicit metadata', async () => {
    await subscribedViewer();
    await blockUser(store, 'u_me', 'u_loud', NOW);
    await blockUser(store, 'u_me', 'u_louder', NOW);
    await Promise.all([
      ...Array.from({ length: 8 }, (_, i) => write(NOW - i * 60_000, { sourceId: ACTOR })),
      ...Array.from({ length: 8 }, (_, i) =>
        write(NOW - (i + 20) * 60_000, {
          sourceId: TAG,
          category: 'cat_calories',
        })
      ),
      ...Array.from({ length: 8 }, (_, i) => write(NOW - (i + 40) * 60_000)),
    ]);
    store.db.resetReturnedRowCount();

    const supply = await listCandidateLanes(
      store,
      ask({ need: { following: 2, channels: 2, explore: 2 } })
    );

    expect(ids(supply, 'following')).toHaveLength(2);
    expect(ids(supply, 'channels')).toHaveLength(2);
    expect(ids(supply, 'explore')).toHaveLength(2);
    // The fake observes output only: six selected paths, three lane metadata
    // rows, and coveredSince. Cursor/plan tests above carry the billed-scan claim.
    expect(store.db.rowsReturned()).toBe(6 + 3 + 1);
  });

  /**
   * The regression this number exists to catch. `CANDIDATES_PER_PAGE = 6` on
   * the old, now-removed `GET /v1/feed` read 540 rows for 90 posts because the
   * server ranker discarded five sixths of them. There is no ranker here to
   * discard anything.
   */
  test('a full 90-candidate sync returns under 100 result rows, not 540', async () => {
    await subscribedViewer();
    await Promise.all([
      ...Array.from({ length: 60 }, (_, i) => write(NOW - i * 60_000, { sourceId: ACTOR })),
      ...Array.from({ length: 60 }, (_, i) =>
        write(NOW - (i + 100) * 60_000, {
          sourceId: TAG,
          category: 'cat_calories',
        })
      ),
      ...Array.from({ length: 60 }, (_, i) => write(NOW - (i + 200) * 60_000)),
    ]);
    store.db.resetReturnedRowCount();

    const supply = await listCandidateLanes(
      store,
      ask({ need: { following: 30, channels: 30, explore: 30 } })
    );

    expect(
      ids(supply, 'following').length +
        ids(supply, 'channels').length +
        ids(supply, 'explore').length
    ).toBe(90);
    expect(store.db.rowsReturned()).toBe(90 + 3 + 1);
  });

  test('a lane nobody asked for is not scanned and its cursor comes back untouched', async () => {
    await subscribedViewer();
    await Promise.all(
      Array.from({ length: 5 }, (_, i) => write(NOW - i * 60_000, { sourceId: ACTOR }))
    );
    const first = await listCandidateLanes(
      store,
      ask({ need: { following: 2, channels: 0, explore: 0 } })
    );
    store.db.resetReturnedRowCount();

    const second = await listCandidateLanes(
      store,
      ask({
        need: { following: 0, channels: 0, explore: 0 },
        cursors: { following: first.lanes.following.nextCursor },
      })
    );

    expect(second.lanes.following.candidates).toEqual([]);
    expect(second.lanes.following.nextCursor).toBe(first.lanes.following.nextCursor);
    // Nothing was learned about the lane, so nothing is claimed about it.
    expect(second.lanes.following.exhausted).toBe(false);
    expect(store.db.rowsReturned()).toBe(1);
  });
});

/**
 * The result meter counts rows handed back, which catches output over-fetch.
 * It cannot see the costlier way this budget breaks: a
 * plan that reads every matching row, sorts them, and *then* applies the LIMIT.
 * D1 bills all of those. So this asks SQLite what it intends to do.
 *
 * Asserting on planner output is a real coupling — the wording is SQLite's, not
 * ours. It is worth it because `USE TEMP B-TREE FOR ORDER BY` is the difference
 * between reading 30 rows and reading the whole hot window, and nothing else
 * available here can tell them apart.
 */
describe('the plan behind the budget', () => {
  function spyOnPrepare(db: CountingD1): { sql: string; params: unknown[] }[] {
    const calls: { sql: string; params: unknown[] }[] = [];
    const real = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const statement = real(sql);
      return {
        ...statement,
        bind: (...params: unknown[]) => {
          calls.push({ sql, params });
          return statement.bind(...params);
        },
      } as D1PreparedStatement;
    };
    return calls;
  }

  async function planOf(request: Partial<CandidateRequest>, marker: string): Promise<string[]> {
    const calls = spyOnPrepare(store.db);
    await listCandidateLanes(store, ask(request));
    const call = calls.find((entry) => entry.sql.includes(marker));
    if (!call) throw new Error(`no statement built ${marker}`);
    const { results } = await store.db
      .prepare(`EXPLAIN QUERY PLAN ${call.sql}`)
      .bind(...call.params)
      .all<{ detail: string }>();
    return results.map((row) => row.detail);
  }

  test('every lane is an index range scan, never a sort', async () => {
    await subscribedViewer();
    await Promise.all([
      write(NOW, { sourceId: ACTOR }),
      write(NOW - 1000, { sourceId: TAG, category: 'cat_calories' }),
      write(NOW - 2000),
    ]);

    const plan = await planOf({ need: { following: 2, channels: 2, explore: 2 } }, 'lane_explore');

    expect(plan.join('\n')).not.toContain('TEMP B-TREE');
    expect(plan.some((step) => step.includes('posts_feed_hot'))).toBe(true);
  });

  /**
   * The reader who asked for uncooled posts leaves `raw` unconstrained, which
   * costs `posts_feed_hot (hidden_at, raw, id)` its ordering. That is what
   * `posts_feed_hot_all` is for, and this is the assertion that says so.
   */
  test('a 暴力模式 reader gets a range scan too, not a sort of the window', async () => {
    await subscribedViewer();
    await Promise.all([write(NOW), write(NOW - 1000, { raw: true }), write(NOW - 2000)]);

    const plan = await planOf(
      { includeRaw: true, need: { following: 0, channels: 0, explore: 2 } },
      'lane_explore'
    );

    expect(plan.join('\n')).not.toContain('TEMP B-TREE');
  });

  /**
   * A second page must start *at* the cursor. Written as
   * `(?1 IS NULL OR id > ?1)` the range constraint disappears and page five
   * re-reads pages one through four to throw them away.
   */
  test('a cursor becomes a range constraint on the index', async () => {
    await subscribedViewer();
    const posts = await Promise.all(Array.from({ length: 4 }, (_, i) => write(NOW - i * 60_000)));

    const plan = await planOf(
      {
        need: { following: 0, channels: 0, explore: 2 },
        cursors: { explore: posts[1]!.id },
      },
      'lane_explore'
    );

    expect(plan.join('\n')).not.toContain('TEMP B-TREE');
    expect(plan.some((step) => /posts_feed_hot.*id>/.test(step))).toBe(true);
  });

  test('source, block and night filters appear only after the bounded hot scan', async () => {
    await subscribedViewer();
    await blockUser(store, 'u_me', 'u_blocked', NOW);
    await write(NOW, { sourceId: ACTOR, category: 'food_treaty' });
    const calls = spyOnPrepare(store.db);

    await listCandidateLanes(
      store,
      ask({
        mode: 'night_snack',
        need: { following: 1, channels: 0, explore: 0 },
      })
    );

    const query = calls.find((call) => call.sql.includes('candidate-supply-query'))?.sql;
    if (!query) throw new Error('candidate query was not captured');
    const scanStart = query.indexOf('lane_following_scan AS MATERIALIZED');
    const eligibleStart = query.indexOf('lane_following_ids AS');
    const scan = query.slice(scanStart, eligibleStart);
    const eligible = query.slice(eligibleStart, query.indexOf("SELECT 'meta:following'"));
    expect(scanStart).toBeGreaterThanOrEqual(0);
    expect(eligibleStart).toBeGreaterThan(scanStart);
    expect(scan).toContain('ORDER BY p.id');
    expect(scan).toContain('LIMIT');
    expect(scan).not.toContain('ps.post_id = p.id');
    expect(scan).not.toContain('p.author_id NOT IN');
    expect(scan).not.toContain('p.category IN');
    expect(eligible).toContain('ps.post_id = p.id');
    expect(eligible).toContain('p.author_id NOT IN');
    expect(eligible).toContain('p.category IN');
    expect(eligible).toContain('ORDER BY p.id');
  });

  test('many operator presets stay within D1 compound-select limits', async () => {
    const calls = spyOnPrepare(store.db);
    const presetSourceIds = Array.from(
      { length: 18 },
      (_, index) => `tag:preset-${index}.example:topic`,
    );

    await listCandidateLanes(
      store,
      ask({
        viewerId: null,
        presetSourceIds,
        need: { following: 0, channels: 1, explore: 0 },
      }),
    );

    const query = calls.find((call) => call.sql.includes('candidate-supply-query'))?.sql;
    if (!query) throw new Error('candidate query was not captured');
    const sourceStart = query.indexOf('lane_channels_sources AS');
    const scanStart = query.indexOf('lane_channels_scan AS');
    const sourceSet = query.slice(sourceStart, scanStart);

    // D1 rejects a compound term for every preset. Keep the subscriptions and
    // presets as two terms at most, and expand the preset ids through JSON1
    // rather than a VALUES list whose rows D1 also counts toward the limit.
    expect((sourceSet.match(/UNION ALL SELECT/g) ?? []).length).toBeLessThanOrEqual(1);
    expect(sourceSet).toContain('json_each');
    expect(sourceSet).not.toContain('VALUES');
  });

  test('a policy sync keeps each D1 compound select under the five-term limit', async () => {
    const calls = spyOnPrepare(store.db);
    const presetSourceIds = Array.from(
      { length: 18 },
      (_, index) => `tag:preset-${index}.example:topic`,
    );

    await listCandidateLanes(
      store,
      ask({
        viewerId: null,
        presetSourceIds,
        need: { following: 0, channels: 1, explore: 1 },
        cursors: {
          following: null,
          channels: 'channel-cursor',
          explore: 'explore-cursor',
          policy: `v1:${NOW - 1}`,
        },
      }),
    );

    const query = calls.find((call) => call.sql.includes('candidate-supply-query'))?.sql;
    if (!query) throw new Error('candidate query was not captured');
    expect(query).toContain('candidate_rows AS');
    expect(query).toContain('candidate_meta AS');
    expect(query).toContain('candidate_invalidations AS');
  });
});

describe('what a lane is allowed to supply', () => {
  test('following is federated actors, channels are tags and presets', async () => {
    await subscribedViewer();
    const fromActor = await write(NOW, { sourceId: ACTOR });
    const fromTag = await write(NOW - 1000, { sourceId: TAG });
    const fromPreset = await write(NOW - 2000, { sourceId: PRESET });
    const fromNobody = await write(NOW - 3000);

    const supply = await listCandidateLanes(store, ask({ presetSourceIds: [PRESET] }));

    expect(ids(supply, 'following')).toEqual([fromActor.id]);
    expect(ids(supply, 'channels')).toEqual([fromTag.id, fromPreset.id]);
    // Explore is everything that cleared the floor, overlaps included — the
    // same post reaching two lanes is two delivery reasons, not two bodies.
    expect(ids(supply, 'explore')).toEqual([
      fromActor.id,
      fromTag.id,
      fromPreset.id,
      fromNobody.id,
    ]);
  });

  test('the supplying source comes back, so a delivery reason has evidence', async () => {
    await subscribedViewer();
    await write(NOW, { sourceId: ACTOR });

    const supply = await listCandidateLanes(store, ask());

    expect(supply.lanes.following.candidates[0]?.sourceIds).toEqual([ACTOR]);
  });

  /**
   * A guest has no subscriptions and will not grow any without signing in, so
   * the lane is exhausted rather than merely empty. An empty lane with a cursor
   * invites a client to keep asking for something that cannot arrive.
   */
  test('a guest has no following lane and no account state leaks into one', async () => {
    await createUser(store, NOW, 'u_me');
    await subscribe(
      store,
      'u_me',
      { kind: 'actor', host: 'matters.town', user: 'hi176' },
      'soft_daily',
      NOW
    );
    await write(NOW, { sourceId: ACTOR });
    const preset = await write(NOW - 1000, { sourceId: PRESET });

    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, presetSourceIds: [PRESET] })
    );

    expect(supply.lanes.following).toMatchObject({
      candidates: [],
      nextCursor: null,
      exhausted: true,
    });
    expect(ids(supply, 'channels')).toEqual([preset.id]);
  });

  test('each lane pages on its own cursor', async () => {
    await subscribedViewer();
    const actors = await Promise.all(
      Array.from({ length: 4 }, (_, i) => write(NOW - i * 60_000, { sourceId: ACTOR }))
    );
    const tags = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        write(NOW - (i + 10) * 60_000, {
          sourceId: TAG,
          category: 'cat_calories',
        })
      )
    );

    const first = await listCandidateLanes(
      store,
      ask({ need: { following: 2, channels: 2, explore: 0 } })
    );
    const second = await listCandidateLanes(
      store,
      ask({
        need: { following: 2, channels: 2, explore: 0 },
        cursors: {
          following: first.lanes.following.nextCursor,
          channels: first.lanes.channels.nextCursor,
        },
      })
    );

    expect(ids(first, 'following')).toEqual([actors[0]!.id, actors[1]!.id]);
    expect(ids(first, 'channels')).toEqual([tags[0]!.id, tags[1]!.id]);
    expect(ids(second, 'following')).toEqual([actors[2]!.id, actors[3]!.id]);
    expect(ids(second, 'channels')).toEqual([tags[2]!.id, tags[3]!.id]);
  });

  test('exclude keeps duplicates out of the response without spending extra rows', async () => {
    const posts = await Promise.all(Array.from({ length: 3 }, (_, i) => write(NOW - i * 60_000)));
    store.db.resetReturnedRowCount();

    const supply = await listCandidateLanes(
      store,
      ask({
        viewerId: null,
        need: { following: 0, channels: 0, explore: 3 },
        exclude: [posts[0]!.id],
      })
    );

    expect(ids(supply, 'explore')).toEqual([posts[1]!.id, posts[2]!.id]);
    // Exclude runs after lane selection: three paths plus lane metadata and
    // coveredSince are returned by SQLite even though only two bodies survive.
    expect(store.db.rowsReturned()).toBe(3 + 1 + 1);
  });
});

describe('the filters that must not be the client’s job', () => {
  test('hidden, uncooled and blocked posts never become candidates', async () => {
    await createUser(store, NOW, 'u_me');
    const plain = await write(NOW);
    const hidden = await write(NOW - 1000);
    const uncooled = await write(NOW - 2000, { raw: true });
    const blocked = await write(NOW - 3000, { authorId: 'u_loud' });
    await hidePost(store, hidden, NOW);
    await blockUser(store, 'u_me', 'u_loud', NOW);

    const supply = await listCandidateLanes(store, ask());

    expect(ids(supply, 'explore')).toEqual([plain.id]);
    expect(ids(supply, 'explore')).not.toContain(uncooled.id);
    expect(ids(supply, 'explore')).not.toContain(blocked.id);
  });

  test('an opted-in viewer gets the uncooled ones, and only by asking', async () => {
    const plain = await write(NOW);
    const uncooled = await write(NOW - 1000, { raw: true });

    const denied = await listCandidateLanes(store, ask({ viewerId: null }));
    const opted = await listCandidateLanes(store, ask({ viewerId: null, includeRaw: true }));

    expect(ids(denied, 'explore')).toEqual([plain.id]);
    expect(ids(opted, 'explore')).toEqual([plain.id, uncooled.id]);
  });

  /**
   * 宵夜模式 is the server's call, so it is a condition in the candidate query
   * rather than something the device applies to what it was given.
   */
  test('after 23:00 only 食物和平條約 is a candidate', async () => {
    const food = await write(NOW, { category: 'food_treaty' });
    const cats = await write(NOW - 1000, { category: 'cat_calories' });

    const day = await listCandidateLanes(store, ask({ viewerId: null }));
    const night = await listCandidateLanes(store, ask({ viewerId: null, mode: 'night_snack' }));

    expect(ids(day, 'explore')).toEqual([food.id, cats.id]);
    expect(ids(night, 'explore')).toEqual([food.id]);
  });
});

describe('invalidations', () => {
  test('a hide, a block and a delete all come back on the same policy cursor', async () => {
    await createUser(store, NOW, 'u_me');
    const kept = await write(NOW);
    const hidden = await write(NOW - 1000);
    const deleted = await write(NOW - 2000);
    const since = NOW + 1000;

    await hidePost(store, hidden, since + 100);
    await deletePost(store, deleted, since + 200);
    await blockUser(store, 'u_me', 'u_loud', since + 300);

    const supply = await listCandidateLanes(
      store,
      ask({ now: since + 400, cursors: { policy: `v1:${since}` } })
    );

    expect(supply.invalidations.postIds.sort()).toEqual([deleted.id, hidden.id].sort());
    expect(supply.invalidations.authorIds).toEqual(['u_loud']);
    expect(supply.invalidations.resetReservoir).toBe(false);
    expect(ids(supply, 'explore')).toEqual([kept.id]);
  });

  /**
   * The tombstone is the whole reason the table exists: `deletePost` removes
   * the row, so without one there is nothing left to tell anybody the post is
   * gone, and it sits in every reservoir until the local TTL expires.
   */
  test('a deleted post leaves a tombstone even though its row is gone', async () => {
    const post = await write(NOW);
    await deletePost(store, post, NOW + 1000);

    const row = await store.db
      .prepare('SELECT post_id, deleted_at FROM post_deletions')
      .all<{ post_id: string; deleted_at: number }>();

    expect(row.results).toEqual([{ post_id: post.id, deleted_at: NOW + 1000 }]);
  });

  test('nothing happened since the cursor means nothing is invalidated', async () => {
    await createUser(store, NOW, 'u_me');
    await write(NOW);

    const supply = await listCandidateLanes(
      store,
      ask({ cursors: { policy: `v1:${NOW - 1000}` } })
    );

    expect(supply.invalidations).toEqual({
      postIds: [],
      authorIds: [],
      resetReservoir: false,
    });
  });

  test('a first sync has no cursor and is not a reset', async () => {
    await write(NOW);

    const supply = await listCandidateLanes(store, ask({ viewerId: null }));

    expect(supply.invalidations.resetReservoir).toBe(false);
    expect(supply.policyCursor).toBe(`v1:${NOW}`);
  });

  test('a cursor past the retention window resets rather than answering short', async () => {
    const post = await write(NOW - 30 * DAY);
    await hidePost(store, post, NOW - 20 * DAY);

    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, cursors: { policy: `v1:${NOW - 30 * DAY}` } })
    );

    expect(supply.invalidations).toEqual({
      postIds: [],
      authorIds: [],
      resetReservoir: true,
    });
  });

  test('a cursor we cannot read is a resync, not an empty list', async () => {
    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, cursors: { policy: 'not-a-cursor' } })
    );

    expect(supply.invalidations.resetReservoir).toBe(true);
  });

  test('a policy cursor from another policy version resets the reservoir', async () => {
    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, cursors: { policy: `v2:${NOW - 1000}` } })
    );

    expect(supply.invalidations.resetReservoir).toBe(true);
  });

  test('a future policy cursor resets instead of skipping future invalidations', async () => {
    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, cursors: { policy: `v1:${NOW + 1}` } })
    );

    expect(supply.invalidations.resetReservoir).toBe(true);
  });

  test('an invalidation written in the cursor millisecond is resent inclusively', async () => {
    const hidden = await write(NOW - 1000);
    await hidePost(store, hidden, NOW);

    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, cursors: { policy: `v1:${NOW}` } })
    );

    expect(supply.invalidations.resetReservoir).toBe(false);
    expect(supply.invalidations.postIds).toEqual([hidden.id]);
  });

  test('more events than one sync carries resets instead of truncating', async () => {
    const since = NOW - DAY;
    const posts = await Promise.all(
      Array.from({ length: CANDIDATE_INVALIDATIONS_MAX + 1 }, (_, i) => write(NOW - i * 60_000))
    );
    await Promise.all(posts.map((post) => hidePost(store, post, since + 1000)));

    const supply = await listCandidateLanes(
      store,
      ask({ viewerId: null, cursors: { policy: `v1:${since}` } })
    );

    expect(supply.invalidations.resetReservoir).toBe(true);
    expect(supply.invalidations.postIds).toEqual([]);
  });

  test('combined invalidations reset at 201 even when every branch is individually under 200', async () => {
    await createUser(store, NOW, 'u_me');
    const since = NOW - DAY;
    const hidden = await Promise.all(
      Array.from({ length: 100 }, (_, i) => write(NOW - i * 60_000))
    );
    await Promise.all(hidden.map((post) => hidePost(store, post, NOW - 1000)));
    await Promise.all(
      Array.from({ length: 101 }, (_, i) => blockUser(store, 'u_me', `u_blocked_${i}`, NOW - 500))
    );

    const supply = await listCandidateLanes(store, ask({ cursors: { policy: `v1:${since}` } }));

    expect(supply.invalidations).toEqual({
      postIds: [],
      authorIds: [],
      resetReservoir: true,
    });
  });

  test('the eviction sweep drops tombstones past retention and keeps the rest', async () => {
    const old = await write(NOW - 30 * DAY);
    const recent = await write(NOW - DAY);
    await deletePost(store, old, NOW - 20 * DAY);
    await deletePost(store, recent, NOW - 1000);

    await evictColdBodies(store, NOW);

    const rows = await store.db
      .prepare('SELECT post_id FROM post_deletions')
      .all<{ post_id: string }>();
    expect(rows.results.map((row) => row.post_id)).toEqual([recent.id]);
  });
});

describe('coveredSince', () => {
  /**
   * Measured, not derived from TEXT_WINDOW_DAYS. The row gate is what bites
   * under federated ingest, and it can leave a window of days where the
   * constant claims 180.
   */
  test('reports the window the row gate actually applied, not 180 days', async () => {
    const posts = await Promise.all(Array.from({ length: 5 }, (_, i) => write(NOW - i * DAY)));
    await evictColdBodies(store, NOW, { windowRows: 2 });

    const supply = await listCandidateLanes(store, ask({ viewerId: null }));

    expect(supply.coveredSince).toBe(posts[1]!.createdAt);
    expect(await hotWindowSince(store)).toBe(posts[1]!.createdAt);
    for (const lane of ['following', 'channels', 'explore'] as const) {
      expect(supply.lanes[lane].coveredSince).toBe(posts[1]!.createdAt);
    }
  });

  test('is measured on the spot before the first eviction has ever run', async () => {
    const oldest = await write(NOW - 3 * DAY);
    await write(NOW);

    const supply = await listCandidateLanes(store, ask({ viewerId: null }));

    expect(supply.coveredSince).toBe(oldest.createdAt);
  });

  test('an archive with no bodies left covers nothing, and says so', async () => {
    await write(NOW);
    await evictColdBodies(store, NOW, { windowRows: 0 });

    const supply = await listCandidateLanes(store, ask({ viewerId: null }));

    expect(supply.coveredSince).toBeNull();
    expect(ids(supply, 'explore')).toEqual([]);
    expect(supply.lanes.explore.exhausted).toBe(true);
  });
});
