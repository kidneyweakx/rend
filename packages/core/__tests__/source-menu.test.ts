import { describe, expect, test } from 'bun:test';
import { menuItemProblems, readBranchDirectory, resolveSourceInput } from '../src';

describe('聯邦飲料單', () => {
  test('every line passes the same checks a typed source does', () => {
    expect(menuItemProblems()).toEqual([]);
  });
});

describe('resolveSourceInput', () => {
  test('reads the forms people paste', () => {
    expect(resolveSourceInput('@hi176@matters.town')).toEqual({
      kind: 'source',
      source: { kind: 'actor', host: 'matters.town', user: 'hi176' },
    });
    expect(resolveSourceInput('https://g0v.social/@poga')).toEqual({
      kind: 'source',
      source: { kind: 'actor', host: 'g0v.social', user: 'poga' },
    });
    expect(resolveSourceInput('#貓@klog.tw')).toEqual({
      kind: 'source',
      source: { kind: 'tag', host: 'klog.tw', tag: '貓' },
    });
    expect(resolveSourceInput('https://social.slat.org/tags/%E6%95%A3%E6%AD%A5')).toEqual({
      kind: 'source',
      source: { kind: 'tag', host: 'social.slat.org', tag: '散步' },
    });
    expect(resolveSourceInput('klog.tw')).toEqual({ kind: 'branch', host: 'klog.tw' });
  });

  test('ordinary words stay ordinary search', () => {
    expect(resolveSourceInput('咖啡')).toBeNull();
    expect(resolveSourceInput('手沖 咖啡')).toBeNull();
    expect(resolveSourceInput('@someone')).toBeNull();
  });
});

describe('readBranchDirectory', () => {
  const account = (overrides: Record<string, unknown>) => ({
    username: 'someone',
    display_name: '某人',
    note: '<p>喜歡散步和貓</p>',
    avatar_static: 'https://files.example/a.png',
    bot: false,
    discoverable: true,
    last_status_at: '2026-09-27',
    followers_count: 9999,
    ...overrides,
  });

  test('keeps opt-in people, drops bots, and never repeats a heated bio', async () => {
    const body = JSON.stringify([
      account({}),
      account({ username: 'newsbot', bot: true }),
      account({ username: 'angry', note: '<p>垃圾政府 智障 去死</p>' }),
    ]);
    const fetch = async () => new Response(body, { status: 200 });
    const read = await readBranchDirectory('g0v.social', { fetch });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.people.map((person) => person.handle)).toEqual([
      '@someone@g0v.social',
      '@angry@g0v.social',
    ]);
    expect(read.people[0]?.bio).toBe('喜歡散步和貓');
    expect(read.people[1]?.bio).toBeNull();
    // No counts cross the boundary at all.
    expect(Object.keys(read.people[0] ?? {})).not.toContain('followers');
  });

  test('a server without the endpoint is unsupported, not empty', async () => {
    const fetch = async () => new Response('nope', { status: 404 });
    expect(await readBranchDirectory('matters.town', { fetch })).toEqual({
      ok: false,
      problem: 'unsupported',
    });
  });
});
