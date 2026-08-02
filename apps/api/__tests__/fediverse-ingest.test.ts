import { POST_MAX_LENGTH } from '@repo/core';
import { describe, expect, test } from 'bun:test';
import { ingestNote, remoteAuthorId, type RemoteNote } from '../src/fediverse/ingest';

const BASE: RemoteNote = {
  objectId: 'https://mastodon.social/users/someone/statuses/1',
  url: 'https://mastodon.social/@someone/1',
  handle: '@someone@mastodon.social',
  host: 'mastodon.social',
  text: '今天的滷味很軟爛，很好',
  topics: ['宵夜'],
  createdAt: Date.parse('2026-08-02T06:00:00Z'),
};

const note = (overrides: Partial<RemoteNote> = {}): RemoteNote => ({ ...BASE, ...overrides });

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
});
