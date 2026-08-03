// 話題 — xrend's answer to Threads topics, and the same thing an ActivityPub
// hashtag is, so a xrend topic federates out as a `Hashtag` tag unchanged.
//
// Same idea as Threads (a tag you can follow a conversation through), opposite
// incentive. Two rules keep it from turning into a trending board:
//
//  1. **A topic goes through the cooler like everything else.** `#認知作戰` is
//     not a topic here; `analyzeHeat` rejects it before the post is written.
//     You cannot smuggle a fight in through the tag.
//  2. **Topics are never ranked by volume or reactions.** The directory sorts by
//     softness — the calmest conversations float to the top. A topic that gets
//     spicy sinks, which is the exact inverse of every trending list.
//
// Everything here is pure so the compose screen can validate a tag as it is
// typed and the API can re-validate it on submit with identical results.

import { analyzeHeat } from './heat';

export const MAX_TOPICS_PER_POST = 3;
export const TOPIC_MAX_LENGTH = 20;

/**
 * The spec's 文末標籤. Suggestions, not a leaderboard — these are the app's own
 * vocabulary, so offering them is not the same as claiming they are popular.
 */
export const SUGGESTED_TOPICS = [
  '隨便啦',
  '沒差',
  '大家開心就好',
  '算了啦',
  '躺平',
  '宵夜',
  '無效知識',
  '路邊的貓',
] as const;

const WHITESPACE = /\s/u;
const STRUCTURAL = new Set(['#', '/', ',']);
const DELETE_CODE_POINT = 0x7f;
const FIRST_PRINTABLE_CODE_POINT = 0x20;

/**
 * Reject characters that would make a topic unsafe to put in a key or a query.
 *
 * Whitespace and `#` make tags ambiguous to parse; `/` breaks the R2 key layout
 * and `,` breaks the comma-separated query params; control characters are never
 * legitimate and would poison a key.
 *
 * Written as a scan rather than a regex on purpose — a character class holding
 * literal control bytes is unreadable and easy to corrupt in an edit.
 */
function hasForbiddenCharacter(topic: string): boolean {
  for (const character of topic) {
    if (STRUCTURAL.has(character)) return true;
    if (WHITESPACE.test(character)) return true;

    const code = character.codePointAt(0) ?? 0;
    if (code < FIRST_PRINTABLE_CODE_POINT || code === DELETE_CODE_POINT) return true;
  }
  return false;
}

export type TopicRejection = 'empty' | 'too_long' | 'bad_characters' | 'too_hot';

export type TopicCheck = { ok: true; topic: string } | { ok: false; reason: TopicRejection };

/** Strip a leading `#` and surrounding space. Does not validate. */
export function normalizeTopic(input: string): string {
  return input.trim().replace(/^#+/, '').trim();
}

/**
 * Validate one topic.
 *
 * The heat bar for a tag is zero tolerance, far stricter than for a post body.
 * A post can be warm and simply get softened on the way in; a tag is a permanent
 * label on a whole conversation and there is no softened version of it. So a
 * topic is refused if `analyzeHeat` finds *any* signal at all — `#垃圾` scores
 * well below the warm threshold as a sentence, and is still not something to
 * name a room after.
 */
export function checkTopic(input: string): TopicCheck {
  const topic = normalizeTopic(input);

  if (!topic) return { ok: false, reason: 'empty' };
  if ([...topic].length > TOPIC_MAX_LENGTH) return { ok: false, reason: 'too_long' };
  if (hasForbiddenCharacter(topic)) return { ok: false, reason: 'bad_characters' };
  if (analyzeHeat(topic).signals.length > 0) return { ok: false, reason: 'too_hot' };

  return { ok: true, topic };
}

export interface TopicListResult {
  /** Valid, de-duplicated, capped at {@link MAX_TOPICS_PER_POST}. */
  topics: string[];
  /** Every input that did not make it, with the reason. Shown verbatim in the UI. */
  rejected: { input: string; reason: TopicRejection }[];
}

/**
 * Validate a whole list. Duplicates collapse silently — tagging a post
 * `#宵夜 #宵夜` is a typo, not an error worth a message.
 */
export function checkTopics(inputs: readonly string[]): TopicListResult {
  const topics: string[] = [];
  const rejected: TopicListResult['rejected'] = [];
  const seen = new Set<string>();

  for (const input of inputs) {
    const checked = checkTopic(input);
    if (!checked.ok) {
      rejected.push({ input, reason: checked.reason });
      continue;
    }
    if (seen.has(checked.topic)) continue;
    if (topics.length >= MAX_TOPICS_PER_POST) {
      rejected.push({ input, reason: 'too_long' });
      continue;
    }
    seen.add(checked.topic);
    topics.push(checked.topic);
  }

  return { topics, rejected };
}

/**
 * Pull `#tags` out of free text so the composer can lift them from what someone
 * typed instead of demanding a separate field. Also how an incoming ActivityPub
 * note's tags are read when the sender did not send a structured `tag` array.
 */
export function extractTopics(text: string): string[] {
  const matches = text.match(/#[^\s#/,]{1,20}/gu) ?? [];
  return checkTopics(matches.map(normalizeTopic)).topics;
}

/** Case-insensitive containment, used by search. Chinese has no case; Latin tags do. */
export function topicMatches(topic: string, query: string): boolean {
  return topic.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}
