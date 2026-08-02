// Typed calls, one per endpoint. Screens use these; nothing calls `apiRequest`
// directly, so the token plumbing lives in exactly one place.

import {
  FeedResponseSchema,
  PostSchema,
  SearchResponseSchema,
  SoftenResultSchema,
  TopicDirectoryResponseSchema,
  type CreatePostInput,
  type FeedResponse,
  type Post,
  type ReactionKind,
  type SearchResponse,
  type SoftenResult,
  type TopicDirectoryResponse,
} from '@repo/core';
import { apiRequest } from './client';
import { ensureSession } from './session';

async function token(): Promise<string> {
  return (await ensureSession()).token;
}

export interface FetchFeedOptions {
  cursor?: string | null;
  limit?: number;
  /** Ids already on screen — keeps an overlapping candidate window from repeating. */
  exclude?: readonly string[];
  signal?: AbortSignal;
}

export async function fetchFeed({
  cursor,
  limit = 20,
  exclude,
  signal,
}: FetchFeedOptions = {}): Promise<FeedResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  if (exclude?.length) query.set('exclude', exclude.slice(0, 50).join(','));

  return apiRequest(`/v1/feed?${query.toString()}`, {
    token: await token(),
    schema: FeedResponseSchema,
    signal,
  });
}

export async function createPost(input: CreatePostInput): Promise<Post> {
  return apiRequest('/v1/posts', {
    method: 'POST',
    body: input,
    token: await token(),
    schema: PostSchema,
  });
}

export async function fetchPost(id: string, signal?: AbortSignal): Promise<Post> {
  return apiRequest(`/v1/posts/${id}`, { token: await token(), schema: PostSchema, signal });
}

export async function deletePost(id: string): Promise<void> {
  await apiRequest(`/v1/posts/${id}`, { method: 'DELETE', token: await token() });
}

/** `kind: null` takes the reaction back. */
export async function reactToPost(id: string, kind: ReactionKind | null): Promise<Post> {
  return apiRequest(`/v1/posts/${id}/reaction`, {
    method: 'PUT',
    body: { kind },
    token: await token(),
    schema: PostSchema,
  });
}

/**
 * Ask the server what it would store for this draft.
 *
 * The compose screen has already rendered the local result by the time this
 * resolves — this only upgrades the preview when the server has a better
 * softener (i.e. Gemini Flash) than the rules the device just ran.
 */
/** The softest-topics directory. Never a trending list — see the API's rank notes. */
export async function fetchTopics(signal?: AbortSignal): Promise<TopicDirectoryResponse> {
  return apiRequest('/v1/topics', {
    token: await token(),
    schema: TopicDirectoryResponseSchema,
    signal,
  });
}

export async function fetchTopicFeed(
  topic: string,
  { cursor, limit = 20, signal }: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {}
): Promise<FeedResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);

  return apiRequest(`/v1/topics/${encodeURIComponent(topic)}?${query.toString()}`, {
    token: await token(),
    schema: FeedResponseSchema,
    signal,
  });
}

/**
 * Search. The response reports how many posts were actually read — the screen
 * shows that rather than implying everything was searched.
 */
export async function search(
  query: string,
  signal?: AbortSignal
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: query });
  return apiRequest(`/v1/search?${params.toString()}`, {
    token: await token(),
    schema: SearchResponseSchema,
    signal,
  });
}

export async function softenDraft(text: string, signal?: AbortSignal): Promise<SoftenResult> {
  return apiRequest('/v1/soften', {
    method: 'POST',
    body: { text },
    token: await token(),
    schema: SoftenResultSchema,
    signal,
  });
}
