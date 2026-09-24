import { sourceId, type FetchLike, type SourceRef } from '@repo/core';
import { beforeEach, describe, expect, test } from 'bun:test';
import {
  countLaneInventory,
  deliveryReasonKey,
  readCandidates,
} from '../algorithm/reservoir';
import { CANDIDATE_WINDOW_MS, sweep } from '../algorithm/retention';
import { createTestDatabase } from '../algorithm/test-helpers';
import type { AlgorithmDatabase } from '../algorithm/types';
import {
  DEVICE_FETCH_FORCE_MIN_INTERVAL_MS,
  DEVICE_FETCH_INTERVAL_MS,
  deviceReasonFor,
  devicePostId,
  forgetDeviceSource,
  isDeviceFetchedPost,
  pickDueSources,
  readDeviceSourcePosts,
  readDeviceSourceStates,
  runDeviceFetch,
} from './device-fetch';
import type { DeviceSource } from './device-sources';

const PROFILE = 'guest:abc';
const NOW = Date.parse('2026-09-24T12:00:00Z');
const HOUR = 60 * 60 * 1000;

interface Status {
  id: string;
  text: string;
  at: number;
  cw?: string;
  acct?: string;
}

function status(entry: Status) {
  return {
    uri: `https://klog.example/users/${entry.acct ?? 'a'}/statuses/${entry.id}`,
    url: `https://klog.example/@${entry.acct ?? 'a'}/${entry.id}`,
    content: `<p>${entry.text}</p>`,
    created_at: new Date(entry.at).toISOString(),
    visibility: 'public',
    spoiler_text: entry.cw ?? '',
    account: { acct: entry.acct ?? 'a', display_name: '滷味王' },
    tags: [],
  };
}

/** A remote server whose pages the test can rewrite between runs. */
function fakeServer() {
  const pages = new Map<string, unknown>();
  const failures = new Map<string, number>();
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const failure = failures.get(url);
    if (failure) return new Response('{}', { status: failure });
    const page = pages.get(url);
    if (page === undefined) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(page), { status: 200 });
  };
  return { pages, failures, calls, fetch };
}

function tagUrl(host: string, tag: string): string {
  return `https://${host}/api/v1/timelines/tag/${encodeURIComponent(tag)}?limit=20&local=false`;
}

function tagSource(host: string, tag: string, addedAt = 0): DeviceSource {
  const source: SourceRef = { kind: 'tag', host, tag };
  return { id: sourceId(source), source, category: 'food_treaty', addedAt };
}

let db: AlgorithmDatabase;
let server: ReturnType<typeof fakeServer>;

beforeEach(async () => {
  db = await createTestDatabase();
  server = fakeServer();
});

async function run(sources: DeviceSource[], extra: Partial<Parameters<typeof runDeviceFetch>[0]> = {}) {
  return runDeviceFetch({
    db,
    profileKey: PROFILE,
    sources,
    allowRaw: false,
    fetch: server.fetch,
    now: () => NOW,
    ...extra,
  });
}

async function held(): Promise<string[]> {
  const entries = await readCandidates(db, PROFILE, {
    cupId: 'cup',
    limit: 100,
    windowMs: CANDIDATE_WINDOW_MS,
    now: NOW,
  });
  return entries.map((entry) => entry.post.text).sort();
}

describe('runDeviceFetch', () => {
  test('imports through the shared policy and marks the supply as the device’s own', async () => {
    const source = tagSource('klog.example', '貓');
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '1', text: '今天的滷味很軟爛', at: NOW - HOUR }),
      status({ id: '2', text: '又是那些覺青在認知作戰，一群垃圾', at: NOW - 2 * HOUR }),
      status({ id: '3', text: '貓咪睡著了', at: NOW - 3 * HOUR, cw: '貓' }),
    ]);

    const summary = await run([source]);
    expect(summary.imported).toBe(1);
    expect(await held()).toEqual(['今天的滷味很軟爛']);

    const [entry] = await readCandidates(db, PROFILE, {
      cupId: 'cup',
      limit: 10,
      windowMs: CANDIDATE_WINDOW_MS,
      now: NOW,
    });
    expect(entry && isDeviceFetchedPost(entry.post)).toBe(true);
    expect(entry?.post.remote?.displayName).toBe('滷味王');
    expect(entry?.deliveryReasons).toEqual([
      { kind: 'subscribed_source', sourceId: source.id, via: 'device' },
    ]);
  });

  test('device supply is invisible to the server-lane inventory that `need` is built from', async () => {
    server.pages.set(tagUrl('klog.example', '貓'), [status({ id: '1', text: '滷味', at: NOW - HOUR })]);
    await run([tagSource('klog.example', '貓')]);

    expect(await countLaneInventory(db, PROFILE, 'cup', CANDIDATE_WINDOW_MS, NOW)).toEqual({
      channels: 0,
      explore: 0,
      following: 0,
    });
  });

  test('the reason key the fetcher writes is the one the reservoir derives', () => {
    const tag = tagSource('klog.example', '貓');
    expect(deliveryReasonKey(deviceReasonFor(tag))).toBe(`device:subscribed_source:${tag.id}`);
  });

  test('暴力模式 lets a hot post in uncooled and marked raw', async () => {
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '2', text: '又是那些覺青在認知作戰，一群垃圾', at: NOW - HOUR }),
    ]);
    await run([tagSource('klog.example', '貓')], { allowRaw: true });

    const [entry] = await readCandidates(db, PROFILE, {
      cupId: 'cup',
      limit: 10,
      windowMs: CANDIDATE_WINDOW_MS,
      now: NOW,
    });
    expect(entry?.post.raw).toBe(true);
    expect(entry?.post.softenedBy).toBe('none');
  });

  test('a post that aged out of the reservoir does not come back as new on the next read', async () => {
    const source = tagSource('klog.example', '貓');
    server.pages.set(tagUrl('klog.example', '貓'), [status({ id: '1', text: '滷味', at: NOW - HOUR })]);
    await run([source]);

    // Two days later the candidate has left the 48-hour window…
    const later = NOW + 2 * CANDIDATE_WINDOW_MS;
    await sweep(db, PROFILE, later);
    // …but the source still lists it on its first page.
    const summary = await run([source], { now: () => later });
    expect(summary.imported).toBe(0);
  });

  test('a post deleted upstream inside the covered window is withdrawn; one outside is left', async () => {
    const source = tagSource('klog.example', '貓');
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '1', text: '第一篇', at: NOW - 1 * HOUR }),
      status({ id: '2', text: '第二篇', at: NOW - 2 * HOUR }),
      status({ id: '3', text: '第三篇', at: NOW - 3 * HOUR }),
    ]);
    await run([source]);
    expect(await held()).toEqual(['第一篇', '第三篇', '第二篇'].sort());

    // Next read: #2 is gone, #3 fell off the page, #4 is new.
    const later = NOW + DEVICE_FETCH_INTERVAL_MS;
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '4', text: '第四篇', at: NOW }),
      status({ id: '1', text: '第一篇', at: NOW - 1 * HOUR }),
    ]);
    const summary = await run([source], { now: () => later });

    expect(summary.withdrawn).toEqual([]);
    // #2 at NOW-2h is *outside* [NOW-1h, NOW], so it is not evidence either way.
    expect(await held()).toEqual(['第一篇', '第三篇', '第二篇', '第四篇'].sort());

    // A read whose window does reach back over #2 settles it.
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '4', text: '第四篇', at: NOW }),
      status({ id: '1', text: '第一篇', at: NOW - 1 * HOUR }),
      status({ id: '5', text: '還在', at: NOW - 3 * HOUR, cw: '有 CW' }),
    ]);
    const settled = await run([source], { now: () => later + DEVICE_FETCH_INTERVAL_MS });
    // #3 at exactly NOW-3h is inside the window too (inclusive), and missing: gone.
    expect([...settled.withdrawn].sort()).toEqual(
      [
        devicePostId('https://klog.example/users/a/statuses/2'),
        devicePostId('https://klog.example/users/a/statuses/3'),
      ].sort(),
    );
    expect(await held()).toEqual(['第一篇', '第四篇'].sort());
  });

  test('an edit upstream updates the stored body in place', async () => {
    const source = tagSource('klog.example', '貓');
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '1', text: '原本', at: NOW - HOUR }),
      status({ id: '9', text: '墊底', at: NOW - 5 * HOUR }),
    ]);
    await run([source]);

    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '1', text: '改過了', at: NOW - HOUR }),
      status({ id: '9', text: '墊底', at: NOW - 5 * HOUR }),
    ]);
    const summary = await run([source], { now: () => NOW + DEVICE_FETCH_INTERVAL_MS });
    expect(summary.updated).toBe(1);
    expect(await held()).toEqual(['墊底', '改過了'].sort());
  });

  test('one post on two tags is one post with two reasons, and leaving one tag keeps it', async () => {
    const cats = tagSource('klog.example', '貓');
    const food = tagSource('klog.example', '美食');
    const shared = status({ id: '1', text: '貓在吃滷味', at: NOW - HOUR });
    // Two anchors either side, so the later read's window spans the shared post.
    const newer = status({ id: '7', text: '新錨', at: NOW - HOUR / 4, acct: 'b' });
    const anchor = status({ id: '8', text: '錨', at: NOW - 4 * HOUR, acct: 'b' });
    server.pages.set(tagUrl('klog.example', '貓'), [newer, shared, anchor]);
    server.pages.set(tagUrl('klog.example', '美食'), [newer, shared, anchor]);
    await run([cats, food]);

    const entries = await readCandidates(db, PROFILE, {
      cupId: 'cup',
      limit: 10,
      windowMs: CANDIDATE_WINDOW_MS,
      now: NOW,
    });
    const post = entries.find((entry) => entry.post.text === '貓在吃滷味');
    expect(post?.deliveryReasons).toHaveLength(2);

    server.pages.set(tagUrl('klog.example', '美食'), [newer, anchor]);
    const summary = await run([cats, food], { now: () => NOW + DEVICE_FETCH_INTERVAL_MS });
    expect(summary.withdrawn).toEqual([]);
    const after = await readCandidates(db, PROFILE, {
      cupId: 'cup',
      limit: 10,
      windowMs: CANDIDATE_WINDOW_MS,
      now: NOW,
    });
    expect(after.find((entry) => entry.post.text === '貓在吃滷味')?.deliveryReasons).toEqual([
      deviceReasonFor(cats),
    ]);
  });

  test('a first read of a quiet account does not import last month', async () => {
    server.pages.set(tagUrl('klog.example', '貓'), [
      status({ id: '1', text: '上個月', at: NOW - 30 * 24 * HOUR }),
    ]);
    const summary = await run([tagSource('klog.example', '貓')]);
    expect(summary.imported).toBe(0);
  });

  test('a failed read records the problem and backs off instead of failing the run', async () => {
    const source = tagSource('g0v.example', '貓');
    server.failures.set(tagUrl('g0v.example', '貓'), 422);
    const summary = await run([source]);
    expect(summary.problems).toEqual({ [source.id]: 'auth_required' });

    const state = (await readDeviceSourceStates(db, PROFILE)).get(source.id);
    expect(state?.lastProblem).toBe('auth_required');
    expect(state?.nextRunAt).toBe(NOW + 24 * HOUR);

    // Pull-to-refresh does not override a hard backoff.
    const forced = await run([source], { force: true, now: () => NOW + 10 * 60 * 1000 });
    expect(forced.ran).toEqual([]);
  });

  test('forget clears the markers so re-adding starts clean', async () => {
    const source = tagSource('klog.example', '貓');
    server.pages.set(tagUrl('klog.example', '貓'), [status({ id: '1', text: '滷味', at: NOW - HOUR })]);
    await run([source]);
    expect(await readDeviceSourcePosts(db, PROFILE, source)).toHaveLength(1);

    await forgetDeviceSource(db, PROFILE, source.id);
    expect((await readDeviceSourceStates(db, PROFILE)).size).toBe(0);
  });
});

describe('pickDueSources', () => {
  test('never-read first, at most two per host, and the rest are counted as deferred', () => {
    const sources = [
      tagSource('matters.example', 'a', 1),
      tagSource('matters.example', 'b', 2),
      tagSource('matters.example', 'c', 3),
      tagSource('klog.example', 'd', 4),
    ];
    const { picked, deferred } = pickDueSources(sources, new Map(), NOW);
    expect(picked.map((source) => source.source.kind === 'tag' && source.source.tag)).toEqual([
      'a',
      'b',
      'd',
    ]);
    expect(deferred).toBe(1);
  });

  test('pull-to-refresh goes early, but not within the minimum interval', () => {
    const source = tagSource('klog.example', '貓');
    const states = new Map([
      [
        source.id,
        {
          sourceId: source.id,
          lastRunAt: NOW,
          lastOkAt: NOW,
          lastProblem: null,
          lastSampled: 1,
          lastImported: 1,
          failures: 0,
          nextRunAt: NOW + DEVICE_FETCH_INTERVAL_MS,
        },
      ],
    ]);
    expect(pickDueSources([source], states, NOW + 1000, { force: true }).picked).toHaveLength(0);
    expect(
      pickDueSources([source], states, NOW + DEVICE_FETCH_FORCE_MIN_INTERVAL_MS, { force: true })
        .picked,
    ).toHaveLength(1);
    expect(pickDueSources([source], states, NOW + 1000).picked).toHaveLength(0);
  });
});
