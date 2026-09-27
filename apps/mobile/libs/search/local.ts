// Search while typing, without asking anybody — spec §10.2 step 1.
//
// Everything here is already on this phone: the candidate reservoir, the
// device source list, the menu that ships in the app, and whatever topic
// directory was last loaded. Typing costs zero requests; the server is asked
// only when the person submits, and then only for what the phone cannot know
// (posts outside its 48-hour reservoir).
//
// The four product words from §10.1, and nothing more technical:
//
//   人物  a fediverse account — the only kind of 人物 there is, since xrend has
//         no in-site following (§5.5). A local author shows up as a post.
//   話題  a topic name.
//   頻道  a tag at a branch.
//   貼文  a post.
//
// A post that an avoid rule removes from the feed is removed here too. Search
// is not a side door around 避雷.

import {
  MENU_ITEMS,
  checkActorSource,
  checkTopic,
  formatSource,
  normalizeTarget,
  type ActorSource,
  type AvoidRule,
  type Post,
  type PostCategory,
  type TagSource,
  type TopicSummary,
} from '@repo/core';
import { openAlgorithmDatabase, readRecentPosts, searchReservoir } from '../algorithm';
import type { DeviceSource } from '../fediverse';

export interface LocalPerson {
  source: ActorSource;
  handle: string;
  displayName: string | null;
  category: PostCategory | null;
}

export interface LocalChannel {
  source: TagSource;
  category: PostCategory | null;
}

export interface LocalResults {
  query: string;
  people: LocalPerson[];
  topics: string[];
  channels: LocalChannel[];
  posts: Post[];
}

const PEOPLE_MAX = 6;
const TOPICS_MAX = 8;
const CHANNELS_MAX = 8;

function avoided(post: Post, avoids: readonly AvoidRule[]): boolean {
  return avoids.some((rule) => {
    if (rule.kind === 'author') return rule.target === post.author.id;
    if (rule.kind === 'keyword') {
      const needle = normalizeTarget(rule.target);
      return (
        needle.length > 0 &&
        (normalizeTarget(post.text).includes(needle) ||
          post.topics.some((topic) => normalizeTarget(topic).includes(needle)))
      );
    }
    return false;
  });
}

function actorFromAuthorId(authorId: string): ActorSource | null {
  if (!authorId.startsWith('remote:')) return null;
  const checked = checkActorSource(authorId.slice('remote:'.length));
  return checked.ok && checked.source.kind === 'actor' ? checked.source : null;
}

export async function searchLocally(
  query: string,
  {
    profileKey,
    avoids,
    violentMode,
    deviceSources,
    knownTopics,
  }: {
    profileKey: string;
    avoids: readonly AvoidRule[];
    violentMode: boolean;
    deviceSources: readonly DeviceSource[];
    knownTopics: readonly string[];
  }
): Promise<LocalResults> {
  const trimmed = query.trim();
  const folded = normalizeTarget(trimmed.replace(/^[#@]/, ''));
  const matches = (value: string) => folded.length > 0 && normalizeTarget(value).includes(folded);

  let posts: Post[] = [];
  try {
    const db = await openAlgorithmDatabase();
    posts = (await searchReservoir(db, profileKey, trimmed.replace(/^[#@]/, ''), 30)).filter(
      (post) => (!post.raw || violentMode) && !avoided(post, avoids)
    );
  } catch {
    // The reservoir is a convenience here; the rest of local search stands.
    posts = [];
  }

  // 人物: remote authors of matching posts, then the lists already on hand.
  const people = new Map<string, LocalPerson>();
  const addPerson = (person: LocalPerson) => {
    if (people.size >= PEOPLE_MAX || people.has(person.handle)) return;
    people.set(person.handle, person);
  };
  for (const post of posts) {
    const source = actorFromAuthorId(post.author.id);
    if (!source) continue;
    const handle = `@${source.user}@${source.host}`;
    if (!matches(handle) && !matches(post.remote?.displayName ?? '')) continue;
    addPerson({ source, handle, displayName: post.remote?.displayName ?? null, category: null });
  }
  for (const entry of deviceSources) {
    if (entry.source.kind !== 'actor') continue;
    const handle = formatSource(entry.source);
    if (matches(handle)) addPerson({ source: entry.source, handle, displayName: null, category: entry.category });
  }
  for (const item of MENU_ITEMS) {
    if (item.source.kind !== 'actor') continue;
    const handle = formatSource(item.source);
    if (matches(handle)) addPerson({ source: item.source, handle, displayName: null, category: item.category });
  }

  // 話題: names seen in matching posts and in the last directory, calm only.
  const topics = new Set<string>();
  for (const name of [...posts.flatMap((post) => post.topics), ...knownTopics]) {
    if (topics.size >= TOPICS_MAX) break;
    if (matches(name) && checkTopic(name).ok) topics.add(name);
  }

  // 頻道: tags at branches — the menu's, and this phone's own list.
  const channels = new Map<string, LocalChannel>();
  const addChannel = (source: TagSource, category: PostCategory | null) => {
    const key = formatSource(source);
    if (channels.size >= CHANNELS_MAX || channels.has(key)) return;
    channels.set(key, { source, category });
  };
  for (const entry of deviceSources) {
    if (entry.source.kind === 'tag' && (matches(entry.source.tag) || matches(entry.source.host))) {
      addChannel(entry.source, entry.category);
    }
  }
  for (const item of MENU_ITEMS) {
    if (item.source.kind === 'tag' && (matches(item.source.tag) || topics.has(item.source.tag))) {
      addChannel(item.source, item.category);
    }
  }

  return {
    query: trimmed,
    people: [...people.values()],
    topics: [...topics],
    channels: [...channels.values()],
    posts,
  };
}

const DIRECTORY_SCAN = 500;
const DIRECTORY_MAX = 30;

/**
 * 最軟的話題, from this phone alone.
 *
 * The server used to be asked for this on every visit to the search tab. The
 * phone already holds the last 48 hours of everything it was sent, so it can
 * answer the same question — which topics are calmest — without a request.
 * Same ordering rule as the server's: softness first, never volume. The counts
 * are `sampled`, because the reservoir is a window and the row says so.
 */
export async function localTopicDirectory({
  profileKey,
  avoids,
  violentMode,
}: {
  profileKey: string;
  avoids: readonly AvoidRule[];
  violentMode: boolean;
}): Promise<TopicSummary[]> {
  const db = await openAlgorithmDatabase();
  const posts = (await readRecentPosts(db, profileKey, DIRECTORY_SCAN)).filter(
    (post) => (!post.raw || violentMode) && !avoided(post, avoids)
  );
  const byName = new Map<string, { heat: number; count: number; last: number }>();
  for (const post of posts) {
    for (const name of new Set(post.topics)) {
      if (!checkTopic(name).ok) continue;
      const entry = byName.get(name) ?? { heat: 0, count: 0, last: 0 };
      entry.heat += post.heat.score;
      entry.count += 1;
      entry.last = Math.max(entry.last, post.createdAt);
      byName.set(name, entry);
    }
  }
  return [...byName.entries()]
    .map(([name, entry]) => ({
      name,
      postCount: entry.count,
      sampled: true,
      softness: Math.max(0, Math.min(1, 1 - entry.heat / entry.count)),
      lastPostAt: entry.last,
    }))
    .sort((a, b) => b.softness - a.softness || b.lastPostAt - a.lastPostAt || a.name.localeCompare(b.name))
    .slice(0, DIRECTORY_MAX);
}
