// Typed calls, one per endpoint. Screens use these; nothing calls `apiRequest`
// directly, so the token plumbing lives in exactly one place.

import {
  FeedResponseSchema,
  PostSchema,
  SoftenResultSchema,
  type CreatePostInput,
  type FeedResponse,
  type Post,
  type ReactionKind,
  type SoftenResult,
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
export async function softenDraft(text: string, signal?: AbortSignal): Promise<SoftenResult> {
  return apiRequest('/v1/soften', {
    method: 'POST',
    body: { text },
    token: await token(),
    schema: SoftenResultSchema,
    signal,
  });
}
