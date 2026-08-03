// The feed's whole async story in one reducer, so the screen owns one value
// instead of six independent `useState`s (rule 9).
//
// Rule 10 shape: state is seeded from the MMKV snapshot in the `useReducer`
// initialiser, so a warm start renders real posts on frame 1. `status: 'cold'`
// — the only state that shows a skeleton — is reachable only when nothing has
// ever been cached.

import type { FeedMode, Post } from '@repo/core';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { ApiError, type ApiErrorCode } from '../api/client';
import { fetchFeed } from '../api/xrend';
import { readFeedSync, writeFeedSync } from './feed-cache';

export interface FeedState {
  posts: Post[];
  mode: FeedMode;
  nextCursor: string | null;
  /** `cold` is a first-ever launch. Everything else already has posts to show. */
  status: 'cold' | 'ready' | 'error';
  error: ApiErrorCode | null;
  /** A silent background refresh. Never clears `posts`. */
  refreshing: boolean;
  loadingMore: boolean;
  generatedAt: number;
}

type FeedAction =
  | { type: 'refresh_start' }
  | { type: 'more_start' }
  | { type: 'page_loaded'; posts: Post[]; mode: FeedMode; cursor: string | null; at: number }
  | { type: 'more_loaded'; posts: Post[]; cursor: string | null; mode: FeedMode }
  | { type: 'failed'; error: ApiErrorCode }
  | { type: 'post_changed'; post: Post }
  | { type: 'post_removed'; id: string }
  | { type: 'post_created'; post: Post };

function initialState(): FeedState {
  const cached = readFeedSync();
  if (!cached) {
    return {
      posts: [],
      mode: 'normal',
      nextCursor: null,
      status: 'cold',
      error: null,
      refreshing: false,
      loadingMore: false,
      generatedAt: 0,
    };
  }

  return {
    posts: cached.response.posts,
    mode: cached.response.mode,
    nextCursor: cached.response.nextCursor,
    status: 'ready',
    error: null,
    refreshing: false,
    loadingMore: false,
    generatedAt: cached.response.generatedAt,
  };
}

function reducer(state: FeedState, action: FeedAction): FeedState {
  switch (action.type) {
    case 'refresh_start':
      return { ...state, refreshing: true, error: null };

    case 'more_start':
      return { ...state, loadingMore: true };

    case 'page_loaded':
      return {
        ...state,
        posts: action.posts,
        mode: action.mode,
        nextCursor: action.cursor,
        status: 'ready',
        error: null,
        refreshing: false,
        generatedAt: action.at,
      };

    case 'more_loaded': {
      // Crossing 23:00 mid-scroll changes what the server will serve. Appending
      // food-only posts under a feed of daytime ones — and keeping the old
      // banner — would misrepresent both, so a mode change replaces the page.
      if (action.mode !== state.mode) {
        return {
          ...state,
          posts: action.posts,
          mode: action.mode,
          nextCursor: action.cursor,
          loadingMore: false,
        };
      }

      const known = new Set(state.posts.map((post) => post.id));
      return {
        ...state,
        posts: [...state.posts, ...action.posts.filter((post) => !known.has(post.id))],
        nextCursor: action.cursor,
        loadingMore: false,
      };
    }

    case 'failed':
      return {
        ...state,
        refreshing: false,
        loadingMore: false,
        error: action.error,
        // A failed refresh must not throw away posts we already have.
        status: state.posts.length > 0 ? 'ready' : 'error',
      };

    case 'post_changed':
      return {
        ...state,
        posts: state.posts.map((post) => (post.id === action.post.id ? action.post : post)),
      };

    case 'post_removed':
      return { ...state, posts: state.posts.filter((post) => post.id !== action.id) };

    case 'post_created':
      return { ...state, posts: [action.post, ...state.posts] };

    default:
      return state;
  }
}

function errorCodeOf(error: unknown): ApiErrorCode {
  return error instanceof ApiError ? error.code : 'unknown';
}

/** A focus event within this window is a no-op — tab switching should feel free. */
const REFRESH_COOLDOWN_MS = 30 * 1000;

let invalidatedAt = 0;

/**
 * Mark the feed stale from outside the hook — compose calls this after posting
 * so returning to the tab shows the new post instead of waiting out the
 * cooldown. Cheaper and less error-prone than threading a callback through the
 * router.
 */
export function invalidateFeed(): void {
  invalidatedAt = Date.now();
}

export function useFeed() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);

  // Refs, not state: these change on every request and nothing renders them.
  const lastLoadedAt = useRef(state.generatedAt);
  const inFlight = useRef<AbortController | null>(null);
  const pageInFlight = useRef<AbortController | null>(null);

  /**
   * Bumped by every refresh. A pagination response carrying an older generation
   * belonged to a feed that has since been replaced, so appending it would splice
   * stale posts into a fresh page and roll the cursor backwards.
   */
  const generation = useRef(0);

  const refresh = useCallback(async (force = false) => {
    const stale = lastLoadedAt.current < invalidatedAt;
    if (!force && !stale && Date.now() - lastLoadedAt.current < REFRESH_COOLDOWN_MS) return;

    inFlight.current?.abort();
    // A page that is still arriving belongs to the feed we are about to discard.
    pageInFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    generation.current += 1;

    dispatch({ type: 'refresh_start' });
    try {
      const response = await fetchFeed({ signal: controller.signal });
      if (controller.signal.aborted) return;

      writeFeedSync(response);
      lastLoadedAt.current = response.generatedAt;
      dispatch({
        type: 'page_loaded',
        posts: response.posts,
        mode: response.mode,
        cursor: response.nextCursor,
        at: response.generatedAt,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      dispatch({ type: 'failed', error: errorCodeOf(error) });
    }
  }, []);

  // Mirrored into a ref in an effect (not during render) so `loadMore` can stay
  // referentially stable — `onEndReached` should not change identity every time
  // a reaction count updates.
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);

  // `loadingMore` lands a render later than this fires, so a fast scroll can
  // call loadMore twice before the flag is visible. The ref closes that window.
  const paging = useRef(false);

  const loadMore = useCallback(async () => {
    const { nextCursor: cursor, posts: ids } = latest.current;
    if (!cursor || paging.current) return;

    paging.current = true;
    const mine = generation.current;
    const controller = new AbortController();
    pageInFlight.current = controller;

    dispatch({ type: 'more_start' });
    try {
      const response = await fetchFeed({
        cursor,
        exclude: ids.map((post) => post.id),
        signal: controller.signal,
      });
      if (controller.signal.aborted || mine !== generation.current) return;

      dispatch({
        type: 'more_loaded',
        posts: response.posts,
        cursor: response.nextCursor,
        mode: response.mode,
      });
    } catch (error) {
      if (controller.signal.aborted || mine !== generation.current) return;
      dispatch({ type: 'failed', error: errorCodeOf(error) });
    } finally {
      paging.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh(state.status === 'cold');
    return () => {
      inFlight.current?.abort();
      pageInFlight.current?.abort();
    };
    // Mount only — `refresh` is stable and re-running this on every status change
    // would refetch the moment the first page lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * A page can come back empty while `nextCursor` says there is more — night
   * mode filters most of a window out. That is not an empty feed, so keep
   * walking rather than letting the screen claim nobody has posted.
   */
  useEffect(() => {
    if (state.status !== 'ready') return;
    if (state.posts.length > 0 || state.nextCursor === null) return;
    if (state.refreshing || state.loadingMore) return;
    void loadMore();
  }, [state.status, state.posts.length, state.nextCursor, state.refreshing, state.loadingMore, loadMore]);

  const applyPost = useCallback((post: Post) => dispatch({ type: 'post_changed', post }), []);
  const removePost = useCallback((id: string) => dispatch({ type: 'post_removed', id }), []);
  const prependPost = useCallback((post: Post) => dispatch({ type: 'post_created', post }), []);

  return { state, refresh, loadMore, applyPost, removePost, prependPost };
}
