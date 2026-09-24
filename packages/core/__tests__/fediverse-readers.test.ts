// The readers run on the Worker and on the phone, so these tests hand them a
// fetch instead of patching a global — which is also how the phone calls them.

import { describe, expect, test } from 'bun:test';
import {
  htmlToText,
  isWithdrawn,
  prepareRemoteNote,
  problemForStatus,
  readSource,
  windowOf,
  type FetchLike,
} from '../src';

type Route = { status?: number; body: unknown };

function fakeFetch(routes: Record<string, Route>): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetch: FetchLike = async (input) => {
    calls.push(input);
    const route = routes[input];
    if (!route) return new Response('not here', { status: 404 });
    return new Response(typeof route.body === 'string' ? route.body : JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, calls };
}

const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

function finger(host: string, user: string, actor: string): Record<string, Route> {
  return {
    [`https://${host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${user}@${host}`)}`]: {
      body: { links: [{ rel: 'self', type: 'application/activity+json', href: actor }] },
    },
  };
}

function create(id: string, actor: string, published: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'Create',
    actor,
    object: {
      id,
      type: 'Note',
      attributedTo: actor,
      content: `<p>${extra.content ?? '今天的滷味很軟爛'}</p>`,
      published,
      to: [PUBLIC],
      url: id,
      ...extra,
    },
  };
}

describe('htmlToText', () => {
  test('an out-of-range numeric entity is left alone instead of throwing', () => {
    expect(() => htmlToText('<p>a&#99999999;b&#xD800;c</p>')).not.toThrow();
    expect(htmlToText('<p>a&#99999999;b</p>')).toBe('a&#99999999;b');
  });

  test('drops the contents of script and style, not only the tags', () => {
    expect(htmlToText('<p>hi</p><script>alert(1)</script><style>p{}</style>')).toBe('hi');
  });
});

describe('covered window', () => {
  test('spans every timestamp read, ignoring unparseable ones', () => {
    expect(windowOf([5, Number.NaN, 1, 9])).toEqual({ oldest: 1, newest: 9 });
    expect(windowOf([Number.NaN])).toBeNull();
  });

  test('a post inside the window and missing from the read is withdrawn', () => {
    const window = { oldest: 100, newest: 200 };
    expect(isWithdrawn({ objectId: 'a', createdAt: 150 }, window, new Set(['b']))).toBe(true);
    expect(isWithdrawn({ objectId: 'a', createdAt: 150 }, window, new Set(['a']))).toBe(false);
  });

  test('a post outside the window says nothing — the page moved, not the post', () => {
    const window = { oldest: 100, newest: 200 };
    expect(isWithdrawn({ objectId: 'a', createdAt: 50 }, window, new Set())).toBe(false);
    expect(isWithdrawn({ objectId: 'a', createdAt: 250 }, window, new Set())).toBe(false);
    expect(isWithdrawn({ objectId: 'a', createdAt: 150 }, null, new Set())).toBe(false);
  });
});

describe('problemForStatus', () => {
  test('rate limits and server errors are transient, not "unsupported"', () => {
    expect(problemForStatus(429)).toBe('unreachable');
    expect(problemForStatus(503)).toBe('unreachable');
    expect(problemForStatus(0)).toBe('unreachable');
    expect(problemForStatus(401)).toBe('auth_required');
    expect(problemForStatus(410)).toBe('not_found');
    expect(problemForStatus(400)).toBe('unsupported');
  });
});

describe('prepareRemoteNote', () => {
  const note = {
    objectId: 'https://h.example/notes/1',
    url: 'https://h.example/notes/1',
    handle: '@a@h.example',
    host: 'h.example',
    text: '今天的滷味很軟爛',
    topics: [],
    images: [],
    createdAt: 0,
  };

  test('a post stamped in the future is clamped to now', () => {
    const now = Date.parse('2026-09-24T00:00:00Z');
    const prepared = prepareRemoteNote(
      { ...note, createdAt: Date.parse('2027-01-01T00:00:00Z') },
      'soft_daily',
      { now }
    );
    if (!prepared.ok) throw new Error('expected import');
    expect(prepared.post.createdAt).toBe(now);
  });

  test('the display name rides along on the remote origin when there is one', () => {
    const prepared = prepareRemoteNote({ ...note, createdAt: 1, displayName: '滷味王' }, 'soft_daily');
    if (!prepared.ok) throw new Error('expected import');
    expect(prepared.post.remote.displayName).toBe('滷味王');

    const bare = prepareRemoteNote({ ...note, createdAt: 1 }, 'soft_daily');
    if (!bare.ok) throw new Error('expected import');
    expect('displayName' in bare.post.remote).toBe(false);
  });
});

describe('readSource — actor outbox', () => {
  test('Misskey: the handle comes from preferredUsername, not the internal id in the URL', async () => {
    const actor = 'https://misskey.example/users/9abcxyz';
    const { fetch } = fakeFetch({
      ...finger('misskey.example', 'neko', actor),
      [actor]: {
        body: {
          id: actor,
          type: 'Person',
          preferredUsername: 'neko',
          name: '貓貓',
          outbox: `${actor}/outbox`,
        },
      },
      [`${actor}/outbox`]: {
        body: {
          type: 'OrderedCollection',
          orderedItems: [create(`${actor}/notes/1`, actor, '2026-09-20T00:00:00Z')],
        },
      },
    });

    const read = await readSource({ kind: 'actor', host: 'misskey.example', user: 'neko' }, { fetch });
    if (!read.ok) throw new Error(read.problem);
    expect(read.notes[0]?.handle).toBe('@neko@misskey.example');
    expect(read.notes[0]?.displayName).toBe('貓貓');
  });

  test('an inline collection is read newest-first, so a long history does not hide new posts', async () => {
    const actor = 'https://matters.example/ap/users/writer';
    const items = Array.from({ length: 60 }, (_, index) =>
      create(
        `${actor}/articles/${index}`,
        actor,
        new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString()
      )
    );
    const { fetch } = fakeFetch({
      ...finger('matters.example', 'writer', actor),
      [actor]: { body: { id: actor, preferredUsername: 'writer', outbox: `${actor}/outbox` } },
      // Oldest first, as an inline collection is free to be.
      [`${actor}/outbox`]: { body: { type: 'OrderedCollection', orderedItems: items } },
    });

    const read = await readSource({ kind: 'actor', host: 'matters.example', user: 'writer' }, { fetch });
    if (!read.ok) throw new Error(read.problem);
    expect(read.notes.some((note) => note.objectId === `${actor}/articles/59`)).toBe(true);
    expect(read.notes.some((note) => note.objectId === `${actor}/articles/0`)).toBe(false);
    expect(read.window?.newest).toBe(Date.UTC(2026, 0, 1) + 59 * 86_400_000);
  });

  test('an embedded first page is read in place instead of guessing a URL', async () => {
    const actor = 'https://pleroma.example/users/p';
    const { fetch, calls } = fakeFetch({
      ...finger('pleroma.example', 'p', actor),
      [actor]: { body: { id: actor, preferredUsername: 'p', outbox: `${actor}/outbox` } },
      [`${actor}/outbox`]: {
        body: {
          type: 'OrderedCollection',
          first: {
            type: 'OrderedCollectionPage',
            orderedItems: [create(`${actor}/objects/1`, actor, '2026-09-20T00:00:00Z')],
          },
        },
      },
    });

    const read = await readSource({ kind: 'actor', host: 'pleroma.example', user: 'p' }, { fetch });
    if (!read.ok) throw new Error(read.problem);
    expect(read.notes).toHaveLength(1);
    expect(calls.some((url) => url.includes('page=true'))).toBe(false);
  });

  test('a reply to the author’s own post is kept; a reply to anyone else is not', async () => {
    const actor = 'https://m.example/users/a';
    const { fetch } = fakeFetch({
      ...finger('m.example', 'a', actor),
      [actor]: { body: { id: actor, preferredUsername: 'a', outbox: `${actor}/outbox` } },
      [`${actor}/outbox`]: {
        body: {
          orderedItems: [
            create(`${actor}/statuses/2`, actor, '2026-09-20T01:00:00Z', {
              inReplyTo: `${actor}/statuses/1`,
              content: '續：滷蛋也很好吃',
            }),
            create(`${actor}/statuses/3`, actor, '2026-09-20T02:00:00Z', {
              inReplyTo: 'https://other.example/users/b/statuses/9',
              content: '同意',
            }),
          ],
        },
      },
    });

    const read = await readSource({ kind: 'actor', host: 'm.example', user: 'a' }, { fetch });
    if (!read.ok) throw new Error(read.problem);
    expect(read.notes.map((note) => note.objectId)).toEqual([`${actor}/statuses/2`]);
    // Both entries still count towards what the read can vouch for.
    expect(read.window?.oldest).toBe(Date.parse('2026-09-20T01:00:00Z'));
  });

  test('authorized fetch: an outbox 401 falls through to the same account via the client API', async () => {
    const actor = 'https://secure.example/users/a';
    const { fetch } = fakeFetch({
      ...finger('secure.example', 'a', actor),
      [actor]: { status: 401, body: {} },
      'https://secure.example/api/v1/accounts/lookup?acct=a': {
        body: { id: '109', acct: 'a', display_name: 'A 先生' },
      },
      'https://secure.example/api/v1/accounts/109/statuses?limit=20&exclude_reblogs=true': {
        body: [
          {
            uri: 'https://secure.example/users/a/statuses/1',
            url: 'https://secure.example/@a/1',
            content: '<p>雨天散步</p>',
            created_at: '2026-09-20T00:00:00Z',
            visibility: 'public',
            account: { acct: 'a', display_name: 'A 先生' },
          },
          {
            uri: 'https://secure.example/users/a/statuses/2',
            content: '<p>續</p>',
            created_at: '2026-09-20T01:00:00Z',
            visibility: 'public',
            in_reply_to_id: '1',
            in_reply_to_account_id: '109',
            account: { acct: 'a' },
          },
        ],
      },
    });

    const read = await readSource({ kind: 'actor', host: 'secure.example', user: 'a' }, { fetch });
    if (!read.ok) throw new Error(read.problem);
    expect(read.notes).toHaveLength(2);
    expect(read.notes[0]?.displayName).toBe('A 先生');
  });

  test('when both doors are shut the truer answer — auth_required — is the one reported', async () => {
    const actor = 'https://secure.example/users/a';
    const { fetch } = fakeFetch({
      ...finger('secure.example', 'a', actor),
      [actor]: { status: 401, body: {} },
      'https://secure.example/api/v1/accounts/lookup?acct=a': { status: 401, body: {} },
    });
    const read = await readSource({ kind: 'actor', host: 'secure.example', user: 'a' }, { fetch });
    expect(read).toEqual({ ok: false, problem: 'auth_required' });
  });
});

describe('readSource — tag timeline', () => {
  test('replies on a tag are refused even when they reply to their own author', async () => {
    const { fetch } = fakeFetch({
      'https://klog.example/api/v1/timelines/tag/%E8%B2%93?limit=20&local=false': {
        body: [
          {
            uri: 'https://klog.example/users/a/statuses/2',
            content: '<p>續</p>',
            created_at: '2026-09-20T01:00:00Z',
            visibility: 'public',
            in_reply_to_id: '1',
            in_reply_to_account_id: '7',
            account: { id: '7', acct: 'a' },
          },
        ],
      },
    });
    const read = await readSource({ kind: 'tag', host: 'klog.example', tag: '貓' }, { fetch });
    if (!read.ok) throw new Error(read.problem);
    expect(read.notes).toHaveLength(0);
    expect(read.skipped).toEqual({ reply: 1 });
  });

  test('a 429 is reported as unreachable, which is the retryable one', async () => {
    const { fetch } = fakeFetch({
      'https://klog.example/api/v1/timelines/tag/%E8%B2%93?limit=20&local=false': {
        status: 429,
        body: {},
      },
    });
    const read = await readSource({ kind: 'tag', host: 'klog.example', tag: '貓' }, { fetch });
    expect(read).toEqual({ ok: false, problem: 'unreachable' });
  });
});
