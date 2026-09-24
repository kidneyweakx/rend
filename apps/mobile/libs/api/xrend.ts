// Typed calls, one per endpoint. Screens use these; nothing calls `apiRequest`
// directly, so the token plumbing lives in exactly one place.

import {
  AuthoredPostsResponseSchema,
  BlockListSchema,
  CandidateRequestSchema,
  CandidateResponseSchema,
  DirectoryResponseSchema,
  FeedResponseSchema,
  LinkedAccountSchema,
  LinkedAccountsResponseSchema,
  PostSchema,
  PushDeviceResponseSchema,
  PushUnregisterResponseSchema,
  StartLinkResponseSchema,
  ReportResultSchema,
  SearchResponseSchema,
  SoftenResponseSchema,
  SourcePostsResponseSchema,
  SourceProbeResponseSchema,
  SubscribeResponseSchema,
  SubscriptionRefreshResponseSchema,
  SubscriptionStateSchema,
  SubscriptionsResponseSchema,
  TopicDirectoryResponseSchema,
  ViolentModeResponseSchema,
  sourceId,
  type AuthoredPostsResponse,
  type CandidateRequest,
  type CandidateResponse,
  type CreatePostInput,
  type DirectoryResponse,
  type FeedResponse,
  type LinkedAccount,
  type LinkedAccountsResponse,
  type Post,
  type PostCategory,
  type PushDeviceRegisterInput,
  type PushDeviceResponse,
  type PushDeviceUnregisterInput,
  type PushUnregisterResponse,
  type PushWakeToggleInput,
  type StartLinkResponse,
  type ReactionKind,
  type BlockList,
  type ReportReason,
  type ReportResult,
  type SearchResponse,
  type SoftenResponse,
  type SourcePostsResponse,
  type SourceProbeResponse,
  type SourceRef,
  type SourceSummary,
  type SubscriptionRefreshResponse,
  type SubscriptionState,
  type SubscriptionsResponse,
  type TopicDirectoryResponse,
  type ViolentModeResponse,
} from "@repo/core";
import * as v from "valibot";
import { apiRequest, featureAbsentOn404 } from "./client";
import { optionalToken as guestToken, requireToken as token } from "./session";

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
  if (cursor) query.set("cursor", cursor);
  if (exclude?.length) query.set("exclude", exclude.slice(0, 50).join(","));

  return apiRequest(`/v1/feed?${query.toString()}`, {
    token: guestToken(),
    schema: FeedResponseSchema,
    signal,
  });
}

/** Supply candidates for the client-owned reservoir; the server never ranks this response. */
export async function fetchCandidates(
  request: CandidateRequest,
  signal?: AbortSignal,
): Promise<CandidateResponse> {
  const body = v.parse(CandidateRequestSchema, request);
  return apiRequest("/v1/feed/candidates", {
    method: "POST",
    body,
    token: guestToken(),
    schema: CandidateResponseSchema,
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
}: {
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
} = {}): Promise<AuthoredPostsResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);

  return apiRequest(`/v1/posts/mine?${query.toString()}`, {
    token: token(),
    schema: AuthoredPostsResponseSchema,
    signal,
  });
}

export async function createPost(input: CreatePostInput): Promise<Post> {
  return apiRequest("/v1/posts", {
    method: "POST",
    body: input,
    token: token(),
    schema: PostSchema,
  });
}

export async function fetchPost(
  id: string,
  signal?: AbortSignal,
): Promise<Post> {
  return apiRequest(`/v1/posts/${id}`, {
    token: token(),
    schema: PostSchema,
    signal,
  });
}

export async function deletePost(id: string): Promise<void> {
  await apiRequest(`/v1/posts/${id}`, { method: "DELETE", token: token() });
}

/** `kind: null` takes the reaction back. */
export async function reactToPost(
  id: string,
  kind: ReactionKind | null,
): Promise<Post> {
  return apiRequest(`/v1/posts/${id}/reaction`, {
    method: "PUT",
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
  note?: string,
): Promise<ReportResult> {
  return apiRequest("/v1/moderation/reports", {
    method: "POST",
    body: { postId, reason, note: note?.trim() || null },
    token: token(),
    schema: ReportResultSchema,
  });
}

export async function blockAuthor(userId: string): Promise<void> {
  await apiRequest(`/v1/moderation/blocks/${encodeURIComponent(userId)}`, {
    method: "PUT",
    token: token(),
  });
}

export async function unblockAuthor(userId: string): Promise<void> {
  await apiRequest(`/v1/moderation/blocks/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    token: token(),
  });
}

export async function fetchBlocks(signal?: AbortSignal): Promise<BlockList> {
  return apiRequest("/v1/moderation/blocks", {
    token: token(),
    schema: BlockListSchema,
    signal,
  });
}

/** The softest-topics directory. Never a trending list — see the API's rank notes. */
export async function fetchTopics(
  signal?: AbortSignal,
): Promise<TopicDirectoryResponse> {
  return apiRequest("/v1/topics", {
    token: guestToken(),
    schema: TopicDirectoryResponseSchema,
    signal,
  });
}

export async function fetchTopicFeed(
  topic: string,
  {
    cursor,
    limit = 20,
    signal,
  }: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<FeedResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);

  return apiRequest(
    `/v1/topics/${encodeURIComponent(topic)}?${query.toString()}`,
    {
      token: guestToken(),
      schema: FeedResponseSchema,
      signal,
    },
  );
}

/**
 * Search. The response reports how many posts were actually read — the screen
 * shows that rather than implying everything was searched.
 */
export async function search(
  query: string,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: query });
  return apiRequest(`/v1/search?${params.toString()}`, {
    token: guestToken(),
    schema: SearchResponseSchema,
    signal,
  });
}

/**
 * `POST /v1/soften`.
 *
 * Without `useAi` this is the rules result — exactly what the compose screen
 * already computed locally with the same `@repo/core` function, and what
 * publishing will store. The one thing the device cannot compute is `quota`:
 * present only when the instance has AI softening, which is how the compose
 * screen knows whether to draw 「用 AI 再軟一次」 at all.
 *
 * With `useAi` — the button, pressed — the server runs the model once. An
 * adopted rewrite comes back as `engine: 'gemini-flash'` with a `token`; send
 * that as `CreatePostInput.softenToken` to publish exactly this text. Anything
 * short of adoption is the rules result, labelled `rules`, and uncharged.
 */
export async function softenDraft(
  text: string,
  { useAi = false, signal }: { useAi?: boolean; signal?: AbortSignal } = {},
): Promise<SoftenResponse> {
  return apiRequest("/v1/soften", {
    method: "POST",
    body: { text, useAi },
    token: token(),
    schema: SoftenResponseSchema,
    signal,
  });
}

/* ── 訂閱（幫忙付水費）──────────────────────────────────────────────────────── */

/**
 * `GET /v1/subscription` — status and this month's AI quota.
 *
 * `null` means the instance sells nothing: the whole route group 404s when
 * RevenueCat is not configured, and that is an absent feature, not an error.
 * The free AI quota still exists on such an instance — `softenDraft` reports it.
 */
export async function fetchSubscriptionState(
  signal?: AbortSignal,
): Promise<SubscriptionState | null> {
  return featureAbsentOn404(
    apiRequest("/v1/subscription", {
      token: token(),
      schema: SubscriptionStateSchema,
      signal,
    }),
  );
}

/**
 * `POST /v1/subscription/refresh` — 還原購買, and what runs after a purchase.
 *
 * The server asks RevenueCat about *the session's own* account and answers.
 * That answer is the only one the app shows: whatever the store SDK believes
 * locally is never the authority (invariant B7). No body on purpose — there is
 * nothing to say about who we are that the session does not already say.
 *
 * `null` ⇒ the feature is absent (404). A RevenueCat outage is a 502 and
 * throws, so "could not ask" is never rendered as "you have nothing".
 */
export async function refreshSubscription(): Promise<SubscriptionRefreshResponse | null> {
  return featureAbsentOn404(
    apiRequest("/v1/subscription/refresh", {
      method: "POST",
      token: token(),
      schema: SubscriptionRefreshResponseSchema,
    }),
  );
}

/* ── 聯邦訂閱 ─────────────────────────────────────────────────────────────── */

/**
 * The instance's own sources, then this account's own subscriptions.
 *
 * Guest token: the presets are not personal, and requiring an account to see
 * them would put the empty screen back for exactly the people who have not
 * chosen anything yet.
 */
export async function fetchSubscriptions(
  signal?: AbortSignal,
): Promise<SubscriptionsResponse> {
  return apiRequest("/v1/sources", {
    token: guestToken(),
    schema: SubscriptionsResponseSchema,
    signal,
  });
}

/**
 * Go and look at a source before offering to subscribe to it.
 *
 * The server actually fetches, so this is slow and rate limited — but it is the
 * only way to know. Half the fediverse cannot be read without an account there:
 * g0v.social answers `auth_required` for any hashtag, and matters.town has no
 * hashtag API at all. Offering a subscribe button without checking would hand
 * someone a row that stays empty forever.
 */
export async function probeSource(
  source: SourceRef,
  signal?: AbortSignal,
): Promise<SourceProbeResponse> {
  return apiRequest("/v1/sources/probe", {
    method: "POST",
    body: { source },
    token: token(),
    schema: SourceProbeResponseSchema,
    signal,
  });
}

/**
 * Subscribe. The response carries the source's standing category, which may not
 * be the one that was asked for — first registrant declares it, and everyone
 * after adopts it. Show what came back, not what was sent.
 */
export async function subscribeToSource(
  source: SourceRef,
  category: PostCategory,
): Promise<SourceSummary> {
  const response = await apiRequest("/v1/sources", {
    method: "POST",
    body: { source, category },
    token: token(),
    schema: SubscribeResponseSchema,
  });
  return response.source;
}

export async function unsubscribeFromSource(source: SourceRef): Promise<void> {
  await apiRequest(`/v1/sources/${encodeURIComponent(sourceId(source))}`, {
    method: "DELETE",
    token: token(),
  });
}

/** One source's posts, newest first. Still obeys 宵夜模式 — see `mode`. */
export async function fetchSourcePosts(
  id: string,
  {
    cursor,
    limit = 20,
    signal,
  }: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<SourcePostsResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);

  return apiRequest(
    `/v1/sources/${encodeURIComponent(id)}/posts?${query.toString()}`,
    {
      token: guestToken(),
      schema: SourcePostsResponseSchema,
      signal,
    },
  );
}

/**
 * 暴力模式 on/off.
 *
 * The server is the authority: it decides what the feed actually returns, and
 * it is what makes the next ingest round stop refusing hot posts. The app
 * mirrors the flag only so the red theme is on the first frame.
 */
export async function setViolentMode(
  enabled: boolean,
): Promise<ViolentModeResponse> {
  return apiRequest("/v1/account/violent-mode", {
    method: "PUT",
    body: { enabled },
    token: token(),
    schema: ViolentModeResponseSchema,
  });
}

/* ── 連結帳號 ─────────────────────────────────────────────────────────────── */

/** Accounts elsewhere this account can publish as. Never carries the tokens. */
export async function fetchLinkedAccounts(
  signal?: AbortSignal,
): Promise<LinkedAccountsResponse> {
  return apiRequest("/v1/links", {
    token: token(),
    schema: LinkedAccountsResponseSchema,
    signal,
  });
}

/**
 * Begin an OAuth link. Returns the URL to open in a real browser session.
 *
 * The server registers xrend on that instance if it has never seen us, so the
 * first person to link an account on a given host pays for one extra round
 * trip. Everyone after reuses the same client.
 */
export async function startAccountLink(
  host: string,
): Promise<StartLinkResponse> {
  return apiRequest("/v1/links/start", {
    method: "POST",
    body: { host },
    token: token(),
    schema: StartLinkResponseSchema,
  });
}

export async function completeAccountLink(
  code: string,
  state: string,
): Promise<LinkedAccount> {
  const response = await apiRequest("/v1/links/complete", {
    method: "POST",
    body: { code, state },
    token: token(),
    schema: v.object({ account: LinkedAccountSchema }),
  });
  return response.account;
}

export async function unlinkAccount(host: string): Promise<void> {
  await apiRequest(`/v1/links/${encodeURIComponent(host)}`, {
    method: "DELETE",
    token: token(),
  });
}

/**
 * A page of fediverse servers, from FediDB.
 *
 * Their index, their ordering, their numbers — the screen credits them and does
 * not re-rank. See the API route for why xrend proxies it instead of the app
 * calling fedidb.org directly.
 */
export async function fetchDirectory({
  cursor,
  software,
  signal,
}: {
  cursor?: string | null;
  software?: string;
  signal?: AbortSignal;
} = {}): Promise<DirectoryResponse> {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  if (software) query.set("software", software);

  const suffix = query.toString();
  return apiRequest(`/v1/directory/servers${suffix ? `?${suffix}` : ""}`, {
    token: guestToken(),
    schema: DirectoryResponseSchema,
    signal,
  });
}

/* ── 資訊提醒: OS wake registration (§15.3) ─────────────────────────────────── */
//
// A token and a boolean — nothing else fits through these schemas (they are
// `strictObject` on the server). Quiet hours, cups and toppings stay on the
// device. The group 404s as a whole when the instance sends no wakes.

/** `PUT /v1/push/device`. `null` ⇒ this instance has no push wakes. */
export async function registerPushDevice(
  input: PushDeviceRegisterInput,
): Promise<PushDeviceResponse | null> {
  return featureAbsentOn404(
    apiRequest("/v1/push/device", {
      method: "PUT",
      body: input,
      token: token(),
      schema: PushDeviceResponseSchema,
    }),
  );
}

/**
 * `PUT /v1/push/device/wake`. `null` ⇒ 404, which here can mean either "not
 * registered to this account" or "no push at all" — the caller registers again
 * and lets that answer decide.
 */
export async function setPushDeviceWake(
  input: PushWakeToggleInput,
): Promise<PushDeviceResponse | null> {
  return featureAbsentOn404(
    apiRequest("/v1/push/device/wake", {
      method: "PUT",
      body: input,
      token: token(),
      schema: PushDeviceResponseSchema,
    }),
  );
}

/** `POST /v1/push/device/unregister` — before a logout or account switch. */
export async function unregisterPushDevice(
  input: PushDeviceUnregisterInput,
): Promise<PushUnregisterResponse | null> {
  return featureAbsentOn404(
    apiRequest("/v1/push/device/unregister", {
      method: "POST",
      body: input,
      token: token(),
      schema: PushUnregisterResponseSchema,
    }),
  );
}
