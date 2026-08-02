import { describe, expect, test } from 'bun:test';
import { analyzeHeat } from '../src/heat';
import {
  MAX_TOPICS_PER_POST,
  TOPIC_MAX_LENGTH,
  checkTopic,
  checkTopics,
  extractTopics,
  normalizeTopic,
  topicMatches,
} from '../src/topics';

describe('normalizeTopic', () => {
  test('strips the hash and surrounding space', () => {
    expect(normalizeTopic('  #宵夜 ')).toBe('宵夜');
    expect(normalizeTopic('##隨便啦')).toBe('隨便啦');
  });
});

describe('checkTopic', () => {
  test('accepts an ordinary soft tag', () => {
    expect(checkTopic('#宵夜')).toEqual({ ok: true, topic: '宵夜' });
  });

  test('rejects an empty tag', () => {
    expect(checkTopic('#')).toEqual({ ok: false, reason: 'empty' });
    expect(checkTopic('   ')).toEqual({ ok: false, reason: 'empty' });
  });

  test('counts length in code points, not UTF-16 units', () => {
    const emoji = '🐈'.repeat(TOPIC_MAX_LENGTH);
    expect(checkTopic(emoji).ok).toBe(true);
    expect(checkTopic(`${emoji}🐈`)).toEqual({ ok: false, reason: 'too_long' });
  });

  test('rejects characters that would break the key layout or the parser', () => {
    for (const bad of ['a b', 'a/b', 'a,b', 'a#b', 'a\tb']) {
      expect(checkTopic(bad)).toEqual({ ok: false, reason: 'bad_characters' });
    }
  });

  test('rejects a tag that would start a fight', () => {
    expect(checkTopic('#認知作戰')).toEqual({ ok: false, reason: 'too_hot' });
    expect(checkTopic('#母豬')).toEqual({ ok: false, reason: 'too_hot' });
  });

  test('zero tolerance — a word too mild to even warm a post is still a bad tag', () => {
    // 「垃圾」 alone scores below the warm threshold, so as a sentence it would
    // only be softened. As a permanent label on a conversation it is refused.
    expect(analyzeHeat('垃圾').level).toBe('calm');
    expect(checkTopic('#垃圾')).toEqual({ ok: false, reason: 'too_hot' });
  });
});

describe('checkTopics', () => {
  test('collapses duplicates without complaining', () => {
    expect(checkTopics(['宵夜', '#宵夜']).topics).toEqual(['宵夜']);
  });

  test('caps the list and reports what was dropped', () => {
    const result = checkTopics(['a', 'b', 'c', 'd']);
    expect(result.topics).toHaveLength(MAX_TOPICS_PER_POST);
    expect(result.rejected).toHaveLength(1);
  });

  test('keeps the good tags when one is rejected', () => {
    const result = checkTopics(['宵夜', '認知作戰', '躺平']);
    expect(result.topics).toEqual(['宵夜', '躺平']);
    expect(result.rejected).toEqual([{ input: '認知作戰', reason: 'too_hot' }]);
  });

  test('an empty list is not an error', () => {
    expect(checkTopics([])).toEqual({ topics: [], rejected: [] });
  });
});

describe('extractTopics', () => {
  test('lifts tags out of what someone typed', () => {
    expect(extractTopics('今天的滷味很好 #宵夜 #隨便啦')).toEqual(['宵夜', '隨便啦']);
  });

  test('silently drops a tag that would not pass validation', () => {
    expect(extractTopics('這樣好嗎 #認知作戰 #躺平')).toEqual(['躺平']);
  });

  test('text with no tags yields nothing', () => {
    expect(extractTopics('便當裡的茄子今天很軟爛')).toEqual([]);
  });
});

describe('topicMatches', () => {
  test('is case-insensitive for Latin tags', () => {
    expect(topicMatches('SoftLife', 'softlife')).toBe(true);
    expect(topicMatches('SoftLife', ' SOFT ')).toBe(true);
  });

  test('matches on substrings for Chinese tags', () => {
    expect(topicMatches('無效知識', '知識')).toBe(true);
    expect(topicMatches('無效知識', '政治')).toBe(false);
  });
});
