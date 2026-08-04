// Typed calls, one per endpoint. Screens use these; nothing calls `apiRequest`
// directly, so the token plumbing lives in exactly one place.

import {
  AuthoredPostsResponseSchema,
  BlockListSchema,
  FeedResponseSchema,
  PostSchema,
  ReportResultSchema,
  SearchResponseSchema,
  SoftenResultSchema,
  TopicDirectoryResponseSchema,
  type AuthoredPostsResponse,
  type CreatePostInput,
  type FeedResponse,
  type Post,
  type ReactionKind,
  type BlockList,
  type ReportReason,
  type ReportResult,
  type SearchResponse,
  type SoftenResult,
  type TopicDirectoryResponse,
} from '@repo/core';
import { apiRequest } from './client';
import { optionalToken as guestToken, requireToken as token } from './session';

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
    token: guestToken(),
    schema: FeedResponseSchema,
    signal,
  });
}

/**
 * Everything the signed-in account has written, newest first.
 *
 * Not a feed call: no ranking, no night-snack filter, and posts that reports
 * pulled from circulation are included with `hidden: true`. This is the only
 * place their author can still reach them.
 */
export async function fetchMyPosts({
  cursor,
  limit = 20,
  signal,
}: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {}): Promise<AuthoredPostsResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);

  return apiRequest(`/v1/posts/mine?${query.toString()}`, {
    token: token(),
    schema: AuthoredPostsResponseSchema,
    signal,
  });
}

export async function createPost(input: CreatePostInput): Promise<Post> {
  return apiRequest('/v1/posts', {
    method: 'POST',
    body: input,
    token: token(),
    schema: PostSchema,
  });
}

export async function fetchPost(id: string, signal?: AbortSignal): Promise<Post> {
  return apiRequest(`/v1/posts/${id}`, { token: token(), schema: PostSchema, signal });
}

export async function deletePost(id: string): Promise<void> {
  await apiRequest(`/v1/posts/${id}`, { method: 'DELETE', token: token() });
}

/** `kind: null` takes the reaction back. */
export async function reactToPost(id: string, kind: ReactionKind | null): Promise<Post> {
  return apiRequest(`/v1/posts/${id}/reaction`, {
    method: 'PUT',
    body: { kind },
    token: token(),
    schema: PostSchema,
  });
}

/**
 * Report a post. Idempotent — reporting twice is the same as once, so a
 * double-tap cannot inflate the count that drives auto-hiding.
 */
export async function reportPost(
  postId: string,
  reason: ReportReason,
  note?: string
): Promise<ReportResult> {
  return apiRequest('/v1/moderation/reports', {
    method: 'POST',
    body: { postId, reason, note: note?.trim() || null },
    token: token(),
    schema: ReportResultSchema,
  });
}

export async function blockAuthor(userId: string): Promise<void> {
  await apiRequest(`/v1/moderation/blocks/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    token: token(),
  });
}

export async function unblockAuthor(userId: string): Promise<void> {
  await apiRequest(`/v1/moderation/blocks/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    token: token(),
  });
}

export async function fetchBlocks(signal?: AbortSignal): Promise<BlockList> {
  return apiRequest('/v1/moderation/blocks', {
    token: token(),
    schema: BlockListSchema,
    signal,
  });
}

/** The softest-topics directory. Never a trending list — see the API's rank notes. */
export async function fetchTopics(signal?: AbortSignal): Promise<TopicDirectoryResponse> {
  return apiRequest('/v1/topics', {
    token: guestToken(),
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
    token: guestToken(),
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
    token: guestToken(),
    schema: SearchResponseSchema,
    signal,
  });
}

/**
 * Ask the server what it would store for this draft.
 *
 * The compose screen has already rendered the local result by the time this
 * resolves — this only upgrades the preview when the server has a better
 * softener (i.e. Gemini Flash) than the rules the device just ran.
 */
export async function softenDraft(text: string, signal?: AbortSignal): Promise<SoftenResult> {
  return apiRequest('/v1/soften', {
    method: 'POST',
    body: { text },
    token: token(),
    schema: SoftenResultSchema,
    signal,
  });
}
