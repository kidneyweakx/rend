import { describe, expect, test } from 'bun:test';
import {
  checkActorSource,
  checkTagSource,
  formatSource,
  normalizeHost,
  parseAcct,
  parseSourceId,
  sourceId,
} from '../src/sources';

describe('normalizeHost', () => {
  test('strips scheme, path, port and case', () => {
    expect(normalizeHost('HTTPS://Klog.TW/explore')).toBe('klog.tw');
    expect(normalizeHost('  matters.town  ')).toBe('matters.town');
    expect(normalizeHost('g0v.social:443')).toBe('g0v.social');
    expect(normalizeHost('@social.slat.org')).toBe('social.slat.org');
  });
});

describe('parseAcct', () => {
  test('reads every form someone might paste', () => {
    const expected = { user: 'hi176', host: 'matters.town' };
    expect(parseAcct('@hi176@matters.town')).toEqual(expected);
    expect(parseAcct('hi176@matters.town')).toEqual(expected);
    expect(parseAcct('acct:hi176@matters.town')).toEqual(expected);
    expect(parseAcct('https://matters.town/@hi176')).toEqual(expected);
    expect(parseAcct('https://matters.town/ap/users/hi176')).toEqual(expected);
  });

  test('reads the author out of a status URL rather than its post id', () => {
    const expected = { user: 'poga', host: 'g0v.social' };
    expect(parseAcct('https://g0v.social/@poga/113085123456789')).toEqual(expected);
    expect(parseAcct('https://g0v.social/users/poga/statuses/113085123456789')).toEqual(expected);
  });

  test('refuses a handle with no host rather than guessing one', () => {
    expect(parseAcct('@hi176')).toBeNull();
    expect(parseAcct('')).toBeNull();
  });
});

describe('checkTagSource', () => {
  test('accepts a soft tag', () => {
    const checked = checkTagSource('klog.tw', '#貓');
    expect(checked).toEqual({ ok: true, source: { kind: 'tag', host: 'klog.tw', tag: '貓' } });
  });

  test('refuses a tag that would name a fight', () => {
    // Same zero-tolerance bar as a xrend 話題: there is no softened version of a
    // room's name, so a hot tag is not a feed we agree to carry at all.
    expect(checkTagSource('klog.tw', '#垃圾')).toEqual({ ok: false, reason: 'too_hot' });
  });

  test('refuses a host that is not a host', () => {
    expect(checkTagSource('not a host', '貓')).toEqual({ ok: false, reason: 'bad_host' });
    expect(checkTagSource('localhost', '貓')).toEqual({ ok: false, reason: 'bad_host' });
  });
});

describe('checkActorSource', () => {
  test('takes a bare username when the host comes from elsewhere', () => {
    expect(checkActorSource('hi176', 'matters.town')).toEqual({
      ok: true,
      source: { kind: 'actor', host: 'matters.town', user: 'hi176' },
    });
  });

  test('takes a full handle on its own', () => {
    expect(checkActorSource('@chihao@g0v.social')).toEqual({
      ok: true,
      source: { kind: 'actor', host: 'g0v.social', user: 'chihao' },
    });
  });

  test('reports which half is wrong', () => {
    expect(checkActorSource('hi176', 'nope')).toEqual({ ok: false, reason: 'bad_host' });
    expect(checkActorSource('not/a/user', 'matters.town')).toEqual({ ok: false, reason: 'bad_user' });
  });
});

describe('sourceId', () => {
  test('round-trips a Chinese tag', () => {
    const source = { kind: 'tag', host: 'klog.tw', tag: '貓' } as const;
    const id = sourceId(source);
    expect(id).toBe('tag:klog.tw:%E8%B2%93');
    expect(parseSourceId(id)).toEqual(source);
  });

  test('round-trips an actor', () => {
    const source = { kind: 'actor', host: 'matters.town', user: 'hi176' } as const;
    expect(sourceId(source)).toBe('actor:matters.town:hi176');
    expect(parseSourceId(sourceId(source))).toEqual(source);
  });

  test('re-validates on parse, so a hot tag cannot get in as an id', () => {
    // The id is a route parameter. If parsing trusted it, the check that
    // refused `#垃圾` on subscribe would be skippable by spelling it this way.
    expect(parseSourceId(`tag:klog.tw:${encodeURIComponent('垃圾')}`)).toBeNull();
  });

  test('rejects ids that are not ids', () => {
    expect(parseSourceId('tag:klog.tw')).toBeNull();
    expect(parseSourceId('actor:klog.tw:')).toBeNull();
    expect(parseSourceId('relay:klog.tw:everything')).toBeNull();
    expect(parseSourceId('tag:not a host:x')).toBeNull();
  });
});

describe('formatSource', () => {
  test('labels both kinds', () => {
    expect(formatSource({ kind: 'tag', host: 'klog.tw', tag: '貓' })).toBe('#貓 · klog.tw');
    expect(formatSource({ kind: 'actor', host: 'matters.town', user: 'hi176' })).toBe(
      '@hi176@matters.town'
    );
  });
});
