// The feed's async story in one reducer. The first frame comes from the
// viewport MMKV; everything after that is the local reservoir and ranker.

import {
  allowedCategoriesAt,
  feedModeAt,
  type AvoidRule,
  type Cup,
  type FeedMode,
  type Post,
} from "@repo/core";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { ApiError, type ApiErrorCode } from "../api/client";
import { fetchCandidates } from "../api/xrend";
import {
  clearProfileViewports,
  localProfileKey,
  markShown,
  openAlgorithmDatabase,
  readCandidates,
  removeAuthors,
  removePosts,
  updateCandidatePost,
} from "../algorithm";
import type { AlgorithmDatabase } from "../algorithm/types";
import { CANDIDATE_WINDOW_MS } from "../algorithm/retention";
import { readCupsSync, readAvoidRulesSync } from "../cups/store";
import {
  patchProfileViewportsSync,
  patchViewportSync,
  readViewportSync,
  writeViewportSync,
} from "../cups/viewport";
import { prefs, viewport } from "../storage";
import { createMobileEmbeddingAdapter } from "../ml/mobile";
import {
  createCandidateSync,
  type CandidateSyncCoordinator,
} from "./candidate-sync";
import { rememberFeedPass } from "./explanation-store";
import { shareProfileFlight } from "./profile-flight";
import { runInboxBackfill } from "../inbox/react";
import { scanLocalPage } from "./local-page";
import { runLocalPipeline, type LocalPipelineResult } from "./local-pipeline";

const PAGE_SIZE = 20;
const LOCAL_SCAN_BATCH = 100;
const LOCAL_SCAN_LIMIT = 500;
const LOCAL_CURSOR = "local";
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

export interface FeedState {
  posts: Post[];
  mode: FeedMode;
  nextCursor: string | null;
  /** `cold` is a first-ever launch. A valid viewport is immediately `ready`. */
  status: "cold" | "ready" | "error";
  error: ApiErrorCode | null;
  refreshing: boolean;
  loadingMore: boolean;
  generatedAt: number;
  diagnostics: FeedDiagnostics | null;
}

export type FeedDiagnostics = Pick<
  LocalPipelineResult,
  | "fallback"
  | "dropped"
  | "modelVersion"
  | "scoringVersion"
  | "semanticActive"
  | "suspendedSemanticAvoids"
>;

type FeedAction =
  | { type: "profile_changed" }
  | { type: "refresh_start" }
  | { type: "more_start" }
  | {
      type: "page_loaded";
      posts: Post[];
      mode: FeedMode;
      cursor: string | null;
      at: number;
      diagnostics: FeedDiagnostics;
    }
  | {
      type: "more_loaded";
      posts: Post[];
      cursor: string | null;
      mode: FeedMode;
      diagnostics: FeedDiagnostics;
    }
  | {
      type: "invalidated";
      postIds: readonly string[];
      authorIds: readonly string[];
    }
  | { type: "failed"; error: ApiErrorCode }
  | { type: "post_changed"; post: Post }
  | { type: "post_removed"; id: string }
  | { type: "post_created"; post: Post };

interface FeedContext {
  profileKey: string;
  cup: Cup;
  cupSnapshot: string;
  avoids: AvoidRule[];
  avoidsSnapshot: string;
  db: AlgorithmDatabase;
  sync: CandidateSyncCoordinator;
  adapter: ReturnType<typeof createMobileEmbeddingAdapter>;
}

function localContextForFirstPaint(): {
  profileKey: string;
  cup: Cup;
  posts: Post[];
} {
  const profileKey = localProfileKey(prefs);
  const cups = readCupsSync(prefs, profileKey);
  const cup =
    cups.cups.find((candidate) => candidate.id === cups.activeCupId) ??
    cups.cups[0];
  if (!cup) throw new Error("No active cup is available.");
  const mode = feedModeAt(new Date());
  const allowedCategories = new Set(
    allowedCategoriesAt(mode === "night_snack"),
  );
  return {
    profileKey,
    cup,
    posts: readViewportSync(viewport, profileKey, cup.id).filter((post) =>
      allowedCategories.has(post.category),
    ),
  };
}

function initialState(): FeedState {
  const local = localContextForFirstPaint();
  return {
    posts: local.posts,
    mode: feedModeAt(new Date()),
    nextCursor: local.posts.length > 0 ? LOCAL_CURSOR : null,
    status: local.posts.length > 0 ? "ready" : "cold",
    error: null,
    refreshing: false,
    loadingMore: false,
    generatedAt: 0,
    diagnostics: null,
  };
}

function reducer(state: FeedState, action: FeedAction): FeedState {
  switch (action.type) {
    case "profile_changed":
      return {
        ...state,
        posts: [],
        mode: feedModeAt(new Date()),
        nextCursor: null,
        status: "cold",
        error: null,
        generatedAt: 0,
        diagnostics: null,
      };

    case "refresh_start":
      return { ...state, refreshing: true, error: null };

    case "more_start":
      return { ...state, loadingMore: true, error: null };

    case "page_loaded":
      return {
        ...state,
        posts: action.posts,
        mode: action.mode,
        nextCursor: action.cursor,
        status: "ready",
        error: null,
        refreshing: false,
        generatedAt: action.at,
        diagnostics: action.diagnostics,
      };

    case "more_loaded": {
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
        posts: [
          ...state.posts,
          ...action.posts.filter((post) => !known.has(post.id)),
        ],
        nextCursor: action.cursor,
        loadingMore: false,
        diagnostics: action.diagnostics,
      };
    }

    case "invalidated": {
      const postIds = new Set(action.postIds);
      const authorIds = new Set(action.authorIds);
      return {
        ...state,
        posts: state.posts.filter(
          (post) => !postIds.has(post.id) && !authorIds.has(post.author.id),
        ),
      };
    }

    case "failed":
      return {
        ...state,
        refreshing: false,
        loadingMore: false,
        error: action.error,
        status: state.posts.length > 0 ? "ready" : "error",
      };

    case "post_changed":
      return {
        ...state,
        posts: state.posts.map((post) =>
          post.id === action.post.id ? action.post : post,
        ),
      };

    case "post_removed":
      return {
        ...state,
        posts: state.posts.filter((post) => post.id !== action.id),
      };

    case "post_created":
      return { ...state, posts: [action.post, ...state.posts] };

    default:
      return state;
  }
}

function errorCodeOf(error: unknown): ApiErrorCode {
  return error instanceof ApiError ? error.code : "unknown";
}

let invalidatedAt = 0;

/** Mark the feed stale after composing a post. */
export function invalidateFeed(): void {
  invalidatedAt = Date.now();
}

async function readRankedPage(
  context: FeedContext,
  now: number,
  mode: FeedMode,
): Promise<{
  entries: Awaited<ReturnType<typeof readCandidates>>;
  hasMore: boolean;
  result: LocalPipelineResult;
}> {
  const needsSemanticModel =
    context.cup.toppings.some((topping) => topping.kind === "semantic") ||
    context.avoids.some((avoid) => avoid.kind === "semantic");
  if (needsSemanticModel && context.adapter.getState().kind !== "ready") {
    await context.adapter.initialize().catch(() => undefined);
  }
  const page = await scanLocalPage({
    batchSize: LOCAL_SCAN_BATCH,
    maxScan: LOCAL_SCAN_LIMIT,
    pageSize: PAGE_SIZE,
    readBatch: ({ limit, offset }) =>
      readCandidates(context.db, context.profileKey, {
        cupId: context.cup.id,
        limit,
        offset,
        now,
        windowMs: CANDIDATE_WINDOW_MS,
      }),
    rank: (entries) =>
      runLocalPipeline(entries, context.cup, {
        mode,
        now,
        avoids: context.avoids,
        embeddingAdapter: context.adapter,
        explain: true,
        limit: PAGE_SIZE,
      }),
  });
  rememberFeedPass(context.profileKey, context.cup.id, page.result);
  return page;
}

function diagnosticsFor(result: LocalPipelineResult): FeedDiagnostics {
  return {
    fallback: result.fallback,
    dropped: result.dropped,
    modelVersion: result.modelVersion,
    scoringVersion: result.scoringVersion,
    semanticActive: result.semanticActive,
    suspendedSemanticAvoids: result.suspendedSemanticAvoids,
  };
}

export function useFeed() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const latest = useRef(state);
  const lastLoadedAt = useRef(state.generatedAt);
  const database = useRef<Promise<AlgorithmDatabase> | null>(null);
  const context = useRef<FeedContext | null>(null);
  const request = useRef<AbortController | null>(null);
  const pageRequest = useRef<AbortController | null>(null);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const paging = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    latest.current = state;
  }, [state]);

  const ensureContext = useCallback(async (): Promise<FeedContext> => {
    const profileKey = localProfileKey(prefs);
    const cups = readCupsSync(prefs, profileKey);
    const cup =
      cups.cups.find((candidate) => candidate.id === cups.activeCupId) ??
      cups.cups[0];
    if (!cup) throw new Error("No active cup is available.");
    const avoids = readAvoidRulesSync(prefs, profileKey);
    const cupSnapshot = JSON.stringify(cup);
    const avoidsSnapshot = JSON.stringify(avoids);

    if (
      context.current?.profileKey === profileKey &&
      context.current.cup.id === cup.id &&
      context.current.cupSnapshot === cupSnapshot &&
      context.current.avoidsSnapshot === avoidsSnapshot
    ) {
      return context.current;
    }

    database.current ??= openAlgorithmDatabase();
    const db = await database.current;
    const previous = context.current;
    if (previous && previous.profileKey !== profileKey) {
      await previous.adapter.release().catch(() => undefined);
    }
    const next: FeedContext = {
      profileKey,
      cup,
      cupSnapshot,
      avoids,
      avoidsSnapshot,
      db,
      // Shared per profile with a background wake's sync (§6.3).
      sync: shareProfileFlight(
        profileKey,
        createCandidateSync({
          db,
          fetchCandidates,
          profileKey,
          cupId: cup.id,
          windowMs: CANDIDATE_WINDOW_MS,
          isProfileCurrent: () => localProfileKey(prefs) === profileKey,
        }),
      ),
      adapter:
        previous?.profileKey === profileKey
          ? previous.adapter
          : createMobileEmbeddingAdapter({
              database: () => database.current ?? Promise.resolve(db),
              profileKey,
            }),
    };
    context.current = next;
    return next;
  }, []);

  const isCurrent = useCallback(
    (candidate: FeedContext, mine: number): boolean => {
      return (
        generation.current === mine &&
        context.current === candidate &&
        localProfileKey(prefs) === candidate.profileKey
      );
    },
    [],
  );

  const refresh = useCallback(
    (force = false): Promise<void> => {
      const stale = lastLoadedAt.current < invalidatedAt;
      const currentProfileKey = localProfileKey(prefs);
      const profileChanged =
        context.current !== null &&
        context.current.profileKey !== currentProfileKey;
      const currentCups = readCupsSync(prefs, currentProfileKey);
      const currentCup =
        currentCups.cups.find(
          (candidate) => candidate.id === currentCups.activeCupId,
        ) ?? currentCups.cups[0];
      const currentAvoids = readAvoidRulesSync(prefs, currentProfileKey);
      const contextConfigChanged =
        context.current !== null &&
        currentCup !== undefined &&
        (context.current.cupSnapshot !== JSON.stringify(currentCup) ||
          context.current.avoidsSnapshot !== JSON.stringify(currentAvoids));
      if (
        !force &&
        !stale &&
        !profileChanged &&
        !contextConfigChanged &&
        Date.now() - lastLoadedAt.current < REFRESH_COOLDOWN_MS
      ) {
        return Promise.resolve();
      }
      if (
        refreshInFlight.current &&
        !force &&
        !profileChanged &&
        !contextConfigChanged
      ) {
        return refreshInFlight.current;
      }

      request.current?.abort();
      pageRequest.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const mine = ++generation.current;
      const contextBefore = context.current;
      if (profileChanged) {
        lastLoadedAt.current = 0;
        dispatch({ type: "profile_changed" });
      }
      dispatch({ type: "refresh_start" });

      const work = (async () => {
        try {
          const active = await ensureContext();
          if (controller.signal.aborted || !isCurrent(active, mine)) return;

          // Model loading is deliberately detached from the first local read.
          void active.adapter.initialize().catch(() => undefined);
          // A cup/recipe edit is a local view change. It must not reveal the
          // recipe to the server by causing a candidate request; an explicit
          // pull-to-refresh still opts into sync via `force`.
          const localOnly =
            contextConfigChanged && !profileChanged && !force;
          const syncResult = localOnly
            ? ({ status: "skipped" } as const)
            : await active.sync.sync({
                force,
                requirePolicySync: true,
                signal: controller.signal,
              });
          if (controller.signal.aborted || !isCurrent(active, mine)) return;
          if (syncResult.status === "stale") return;

          const now = Date.now();
          let mode = feedModeAt(new Date());
          let reset = false;
          let invalidatedPostIds: readonly string[] = [];
          let invalidatedAuthorIds: readonly string[] = [];
          if (syncResult.status === "success") {
            mode = syncResult.data.mode;
            reset = syncResult.data.invalidations.resetReservoir;
            invalidatedPostIds = syncResult.data.invalidations.postIds;
            invalidatedAuthorIds = syncResult.data.invalidations.authorIds;
            if (reset) {
              clearProfileViewports(viewport, active.profileKey);
            } else {
              patchProfileViewportsSync(
                viewport,
                active.profileKey,
                syncResult.data.invalidations,
              );
            }
          }

          const ranked = await readRankedPage(active, now, mode);
          if (controller.signal.aborted || !isCurrent(active, mine)) return;

          const invalidatedPosts = new Set(invalidatedPostIds);
          const invalidatedAuthors = new Set(invalidatedAuthorIds);
          const contextChanged = contextBefore !== active;
          const previous =
            reset || contextChanged
              ? []
              : latest.current.posts.filter(
                  (post) =>
                    !invalidatedPosts.has(post.id) &&
                    !invalidatedAuthors.has(post.author.id),
                );
          const modeChanged = latest.current.mode !== mode;
          const keepPrevious =
            !reset &&
            !contextChanged &&
            !modeChanged &&
            ranked.result.ranked.length === 0 &&
            previous.length > 0;
          const posts = keepPrevious ? previous : ranked.result.ranked;

          if (ranked.result.ranked.length > 0) {
            await markShown(
              active.db,
              active.profileKey,
              active.cup.id,
              ranked.result.ranked.map((post) => post.id),
              now,
            );
            if (controller.signal.aborted || !isCurrent(active, mine)) return;
            writeViewportSync(
              viewport,
              active.profileKey,
              active.cup.id,
              ranked.result.ranked,
            );
          }

          if (controller.signal.aborted || !isCurrent(active, mine)) return;
          const hadContent = posts.length > 0;
          const failedWithoutContent =
            (syncResult.status === "offline" ||
              syncResult.status === "error") &&
            !hadContent;
          if (failedWithoutContent) {
            dispatch({ type: "failed", error: errorCodeOf(syncResult.error) });
            return;
          }

          if (syncResult.status === "success") {
            lastLoadedAt.current = syncResult.data.generatedAt;
            void runInboxBackfill();
          }
          dispatch({
            type: "page_loaded",
            posts,
            mode,
            cursor: ranked.hasMore ? LOCAL_CURSOR : null,
            at: lastLoadedAt.current,
            diagnostics: diagnosticsFor(ranked.result),
          });
        } catch (error) {
          const active = context.current;
          if (controller.signal.aborted || !active || !isCurrent(active, mine))
            return;
          dispatch({ type: "failed", error: errorCodeOf(error) });
        }
      })().finally(() => {
        if (refreshInFlight.current === work) refreshInFlight.current = null;
        if (request.current === controller) request.current = null;
      });
      refreshInFlight.current = work;
      return work;
    },
    [ensureContext, isCurrent],
  );

  const loadMore = useCallback(async () => {
    const snapshot = latest.current;
    if (!snapshot.nextCursor || paging.current) return;
    const contextBefore = context.current;
    paging.current = true;
    const mine = generation.current;
    const controller = new AbortController();
    pageRequest.current = controller;
    dispatch({ type: "more_start" });

    try {
      const active = await ensureContext();
      if (controller.signal.aborted || !isCurrent(active, mine)) return;

      const syncResult = await active.sync.sync({ signal: controller.signal });
      if (controller.signal.aborted || !isCurrent(active, mine)) return;
      if (syncResult.status === "stale") return;

      const now = Date.now();
      if (syncResult.status === "success") {
        if (syncResult.data.invalidations.resetReservoir) {
          clearProfileViewports(viewport, active.profileKey);
        } else {
          patchProfileViewportsSync(
            viewport,
            active.profileKey,
            syncResult.data.invalidations,
          );
        }
        if (
          syncResult.data.invalidations.postIds.length ||
          syncResult.data.invalidations.authorIds.length
        ) {
          dispatch({
            type: "invalidated",
            postIds: syncResult.data.invalidations.postIds,
            authorIds: syncResult.data.invalidations.authorIds,
          });
        }
      }

      const mode =
        syncResult.status === "success"
          ? syncResult.data.mode
          : feedModeAt(new Date());
      const ranked = await readRankedPage(active, now, mode);
      if (controller.signal.aborted || !isCurrent(active, mine)) return;

      const reset =
        syncResult.status === "success" &&
        syncResult.data.invalidations.resetReservoir;
      const contextChanged = contextBefore !== active;
      const replace = reset || contextChanged;
      const known = replace
        ? new Set<string>()
        : new Set(latest.current.posts.map((post) => post.id));
      const posts = ranked.result.ranked.filter((post) => !known.has(post.id));
      if (posts.length > 0) {
        await markShown(
          active.db,
          active.profileKey,
          active.cup.id,
          posts.map((post) => post.id),
          now,
        );
        if (controller.signal.aborted || !isCurrent(active, mine)) return;
        writeViewportSync(viewport, active.profileKey, active.cup.id, posts);
      }

      const cursor =
        posts.length > 0 && ranked.hasMore
          ? LOCAL_CURSOR
          : null;
      if (syncResult.status === "success") {
        lastLoadedAt.current = syncResult.data.generatedAt;
        void runInboxBackfill();
      }
      if (replace) {
        dispatch({
          type: "page_loaded",
          posts,
          mode,
          cursor,
          at: lastLoadedAt.current,
          diagnostics: diagnosticsFor(ranked.result),
        });
      } else {
        dispatch({
          type: "more_loaded",
          posts,
          mode,
          cursor,
          diagnostics: diagnosticsFor(ranked.result),
        });
      }
    } catch (error) {
      if (!controller.signal.aborted)
        dispatch({ type: "failed", error: errorCodeOf(error) });
    } finally {
      paging.current = false;
      if (pageRequest.current === controller) pageRequest.current = null;
    }
  }, [ensureContext, isCurrent]);

  useEffect(() => {
    void refresh(latest.current.status === "cold");
    return () => {
      request.current?.abort();
      pageRequest.current?.abort();
      generation.current += 1;
    };
    // Mount only. Focus refresh is handled by the screen's useFocusEffect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyPost = useCallback((post: Post) => {
    dispatch({ type: "post_changed", post });
    const active = context.current;
    if (!active || localProfileKey(prefs) !== active.profileKey) return;
    const posts = readViewportSync(
      viewport,
      active.profileKey,
      active.cup.id,
    ).map((item) => (item.id === post.id ? post : item));
    writeViewportSync(viewport, active.profileKey, active.cup.id, posts);
    void updateCandidatePost(active.db, active.profileKey, post).catch(
      () => undefined,
    );
  }, []);

  const removePost = useCallback((id: string) => {
    dispatch({ type: "post_removed", id });
    const active = context.current;
    if (!active || localProfileKey(prefs) !== active.profileKey) return;
    patchViewportSync(viewport, active.profileKey, active.cup.id, {
      postIds: [id],
    });
    void removePosts(active.db, active.profileKey, [id]);
  }, []);

  /**
   * Take posts off the screen without touching the reservoir — 「不要看這篇」
   * and a new avoid rule. Unlike `removePost`, the candidate stays: a dismissal
   * belongs to one cup and an avoid can be deleted again, so neither is a
   * reason to forget the post exists. `profile` patches every cup's stored
   * screenful (an avoid is global); `cup` only this one (a dismissal is not).
   */
  const hidePosts = useCallback(
    (ids: readonly string[], scope: "cup" | "profile" = "cup") => {
      dispatch({ type: "invalidated", postIds: ids, authorIds: [] });
      const active = context.current;
      if (!active || localProfileKey(prefs) !== active.profileKey) return;
      if (scope === "profile") {
        patchProfileViewportsSync(viewport, active.profileKey, { postIds: ids });
      } else {
        patchViewportSync(viewport, active.profileKey, active.cup.id, {
          postIds: ids,
        });
      }
    },
    [],
  );

  const removeAuthor = useCallback((authorId: string) => {
    dispatch({ type: "invalidated", postIds: [], authorIds: [authorId] });
    const active = context.current;
    if (!active || localProfileKey(prefs) !== active.profileKey) return;
    patchProfileViewportsSync(viewport, active.profileKey, {
      authorIds: [authorId],
    });
    void removeAuthors(active.db, active.profileKey, [authorId]);
  }, []);

  const prependPost = useCallback((post: Post) => {
    dispatch({ type: "post_created", post });
    const active = context.current;
    if (!active || localProfileKey(prefs) !== active.profileKey) return;
    const current = readViewportSync(
      viewport,
      active.profileKey,
      active.cup.id,
    );
    writeViewportSync(viewport, active.profileKey, active.cup.id, [
      post,
      ...current,
    ]);
  }, []);

  return {
    state,
    refresh,
    loadMore,
    applyPost,
    removePost,
    removeAuthor,
    hidePosts,
    prependPost,
  };
}
