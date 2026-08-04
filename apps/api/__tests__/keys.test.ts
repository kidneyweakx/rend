import { describe, expect, test } from 'bun:test';
import {
  isPostId,
  newPostId,
  postIdCreatedAt,
  postKey,
} from '../src/storage/keys';

describe('post ids', () => {
  test('a newer post sorts before an older one', () => {
    const older = newPostId(Date.parse('2026-08-01T00:00:00Z'));
    const newer = newPostId(Date.parse('2026-08-02T00:00:00Z'));
    // R2 lists lexicographically — this ordering *is* the feed index.
    expect([older, newer].sort()).toEqual([newer, older]);
  });

  test('one thousand ids in the same millisecond are still unique', () => {
    const at = Date.now();
    const ids = new Set(Array.from({ length: 1000 }, () => newPostId(at)));
    expect(ids.size).toBe(1000);
  });

  test('the timestamp survives a round trip through the id', () => {
    const at = Date.parse('2026-08-02T06:30:00Z');
    expect(postIdCreatedAt(newPostId(at))).toBe(at);
  });

  test('garbage is rejected rather than silently accepted', () => {
    expect(isPostId('../../etc/passwd')).toBe(false);
    expect(isPostId('09998234567890-XYZ')).toBe(false);
    expect(postIdCreatedAt('nope')).toBeNull();
  });
});
