import {
  CANDIDATE_EXCLUDE_MAX,
  CANDIDATE_LANES,
  CANDIDATE_NEED_PER_LANE_MAX,
  CANDIDATE_NEED_TOTAL_MAX,
  type CandidateLane,
  type CandidateNeed,
  type CandidateRequest,
  type CandidateResponse,
} from "@repo/core";
import { CANDIDATE_WINDOW_MS, sweep } from "../algorithm/retention";
import {
  commitSync,
  countLaneInventory,
  readCursors,
  readRecentPostIds,
} from "../algorithm/reservoir";
import type {
  AlgorithmDatabase,
  CursorAdvance,
  ReservoirCursors,
} from "../algorithm/types";

/** §6.2: refill before hard filtering, when a lane has fewer than 40 posts. */
export const CANDIDATE_LOW_WATER_THRESHOLD = 40;

/**
 * What a head sync asks each lane for even when the lane is "full".
 *
 * A full lane is full of posts that were new *last* time. Without a floor, a
 * reservoir that reached 40 once would never ask for anything newer again.
 */
export const CANDIDATE_HEAD_NEED = 20;

export type FetchCandidates = (
  request: CandidateRequest,
  signal?: AbortSignal,
) => Promise<CandidateResponse>;

export interface CandidateSyncOptions {
  db: AlgorithmDatabase;
  fetchCandidates: FetchCandidates;
  profileKey: string;
  /**
   * The cup whose unshown inventory `need` is counted against. A getter, so one
   * coordinator — and so one in-flight request — serves the whole profile
   * while the active cup changes underneath it (§6.3: single-flight is per
   * profile, not per cup).
   */
  cupId: string | (() => string);
  windowMs?: number;
  now?: () => number;
  /** Lets the owner discard a response if the active account changed. */
  isProfileCurrent?: () => boolean;
}

export interface CandidateSyncCallOptions {
  force?: boolean;
  /**
   * `head` asks every lane for its newest posts (null lane cursors) and
   * revives lanes marked exhausted; `tail` — the default — continues each lane
   * from its stored cursor towards older posts.
   *
   * The server pages one way only, newest first, so a sync that always sent
   * the stored cursor could never see a post published after the first sync,
   * nor a lane that was empty on day one (a new account with no follows) and
   * filled later. Refresh is when the reader asks "what's new", so refresh is
   * a head sync; scrolling to the end is a tail sync.
   *
   * Known and accepted: if more than one head page arrives between two
   * refreshes, the posts between that page and the previous head are skipped
   * rather than paged in. The reservoir is a 48-hour window, not an archive,
   * and the tail never re-walks ground it has covered.
   */
  direction?: "head" | "tail";
  /** Refreshes policy invalidations even when all content lanes are full. */
  requirePolicySync?: boolean;
  signal?: AbortSignal;
}

export type CandidateSyncResult =
  | { status: "success"; data: CandidateResponse }
  | { status: "skipped"; data: null; reason: "inventory_sufficient" }
  | { status: "offline"; data: null; error: unknown }
  | { status: "error"; data: null; error: unknown }
  | { status: "stale"; data: null; reason: "generation" | "profile" };

export interface CandidateSyncCoordinator {
  sync(options?: CandidateSyncCallOptions): Promise<CandidateSyncResult>;
  invalidate(): void;
  setProfileKey(profileKey: string): void;
}

/**
 * Turn the raw reservoir counts into the privacy-safe request need.
 *
 * The low-water threshold is intentionally independent of cups, avoids and
 * ranking. If all lanes are thirsty, the total API cap is shared
 * proportionally so one lane cannot consume the whole sync by iteration order.
 */
export function deriveCandidateNeed(
  inventory: Readonly<Record<CandidateLane, number>>,
  exhausted: Partial<Readonly<Record<CandidateLane, boolean>>> = {},
  direction: "head" | "tail" = "tail",
): CandidateNeed {
  const raw = Object.fromEntries(
    CANDIDATE_LANES.map((lane) => {
      const deficit = Math.max(
        0,
        CANDIDATE_LOW_WATER_THRESHOLD - inventory[lane],
      );
      // Exhaustion is a statement about the tail. The head of a lane can have
      // grown since, which is what a refresh is for, so it never zeroes it.
      // The floor is fixed rather than tied to anything the recipe filtered,
      // so it says nothing about the recipe (§21.2-15).
      if (direction === "head") {
        return [
          lane,
          Math.min(
            Math.max(deficit, CANDIDATE_HEAD_NEED),
            CANDIDATE_NEED_PER_LANE_MAX,
          ),
        ];
      }
      return [
        lane,
        exhausted[lane] ? 0 : Math.min(deficit, CANDIDATE_NEED_PER_LANE_MAX),
      ];
    }),
  ) as CandidateNeed;

  const total = CANDIDATE_LANES.reduce((sum, lane) => sum + raw[lane], 0);
  if (total <= CANDIDATE_NEED_TOTAL_MAX) return raw;

  const scaled = Object.fromEntries(
    CANDIDATE_LANES.map((lane) => [
      lane,
      Math.floor((raw[lane] * CANDIDATE_NEED_TOTAL_MAX) / total),
    ]),
  ) as CandidateNeed;
  let allocated = CANDIDATE_LANES.reduce((sum, lane) => sum + scaled[lane], 0);

  while (allocated < CANDIDATE_NEED_TOTAL_MAX) {
    const lane = CANDIDATE_LANES.find(
      (candidate) => scaled[candidate] < raw[candidate],
    );
    if (!lane) break;
    scaled[lane] += 1;
    allocated += 1;
  }

  return scaled;
}

/**
 * The positions to store after a response.
 *
 * A tail response's positions are stored as they came. A head response
 * started from the top, so its lane cursor points just below the newest
 * posts; adopting it would throw away how far the tail had already read. A
 * lane therefore keeps its stored tail when it has a live one, and takes the
 * head's position only when it had none or had run dry. The policy cursor is
 * never part of this: it always advances.
 */
export function settleCursors(
  stored: ReservoirCursors,
  response: Pick<CandidateResponse, "cursor" | "exhausted" | "coveredSince">,
  options: { direction: "head" | "tail"; reset: boolean },
): CursorAdvance {
  const advance: CursorAdvance = {
    cursor: { ...response.cursor },
    exhausted: { ...response.exhausted },
    coveredSince: { ...response.coveredSince },
  };
  if (options.direction === "tail" || options.reset) return advance;

  for (const lane of CANDIDATE_LANES) {
    const tail = stored[lane];
    if (tail.cursor === null || tail.exhausted) continue;
    advance.cursor[lane] = tail.cursor;
    advance.exhausted[lane] = false;
    advance.coveredSince[lane] = tail.coveredSince;
  }
  return advance;
}

export function createCandidateSync(
  options: CandidateSyncOptions,
): CandidateSyncCoordinator {
  let activeProfileKey = options.profileKey;
  let generation = 0;
  let inFlight: Promise<CandidateSyncResult> | null = null;

  const sync = (
    callOptions: CandidateSyncCallOptions = {},
  ): Promise<CandidateSyncResult> => {
    if (inFlight) return inFlight;

    const requestGeneration = generation;
    const requestProfileKey = activeProfileKey;
    const isProfileCurrent = () =>
      activeProfileKey === requestProfileKey &&
      (options.isProfileCurrent?.() ?? true);
    const isGenerationCurrent = () => generation === requestGeneration;
    let requestPromise: Promise<CandidateSyncResult>;
    requestPromise = executeSync(
      options,
      requestProfileKey,
      () => isProfileCurrent() && isGenerationCurrent(),
      () =>
        options.isProfileCurrent?.() === false ||
        activeProfileKey !== requestProfileKey
          ? "profile"
          : "generation",
      callOptions,
    ).finally(() => {
      if (inFlight === requestPromise) inFlight = null;
    });
    inFlight = requestPromise;
    return requestPromise;
  };

  return {
    sync,
    invalidate() {
      generation += 1;
    },
    setProfileKey(profileKey: string) {
      if (profileKey === activeProfileKey) return;
      activeProfileKey = profileKey;
      generation += 1;
    },
  };
}

async function executeSync(
  options: CandidateSyncOptions,
  profileKey: string,
  isCurrent: () => boolean,
  staleReason: () => "generation" | "profile",
  callOptions: CandidateSyncCallOptions,
): Promise<CandidateSyncResult> {
  const now = options.now?.() ?? Date.now();
  const windowMs = options.windowMs ?? CANDIDATE_WINDOW_MS;

  try {
    const inventory = await countLaneInventory(
      options.db,
      profileKey,
      typeof options.cupId === "function" ? options.cupId() : options.cupId,
      windowMs,
      now,
    );
    const cursors = await readCursors(options.db, profileKey);
    const direction = callOptions.direction ?? "tail";
    const need = deriveCandidateNeed(
      inventory,
      {
        channels: cursors.channels.exhausted,
        explore: cursors.explore.exhausted,
        following: cursors.following.exhausted,
      },
      direction,
    );

    if (!isCurrent())
      return { status: "stale", data: null, reason: staleReason() };
    if (
      !callOptions.force &&
      !callOptions.requirePolicySync &&
      CANDIDATE_LANES.every((lane) => need[lane] === 0)
    ) {
      return { status: "skipped", data: null, reason: "inventory_sufficient" };
    }

    const exclude = await readRecentPostIds(options.db, profileKey, {
      limit: CANDIDATE_EXCLUDE_MAX,
      now,
      windowMs,
    });
    if (!isCurrent())
      return { status: "stale", data: null, reason: staleReason() };

    const head = direction === "head";
    const request: CandidateRequest = {
      cursor: {
        following: head ? null : cursors.following.cursor,
        channels: head ? null : cursors.channels.cursor,
        explore: head ? null : cursors.explore.cursor,
        policy: cursors.policy.cursor,
      },
      need,
      exclude: exclude.slice(0, CANDIDATE_EXCLUDE_MAX),
    };

    // The coordinator is shared by refresh, pagination and foreground sync.
    // A caller's AbortSignal belongs to that caller's render path; passing the
    // first caller's signal into the shared HTTP request would let an aborted
    // pagination request cancel a refresh that joined the same flight. The
    // owners still check their own signal immediately after this promise
    // resolves, while profile/generation guards protect the shared commit.
    const response = await options.fetchCandidates(request);
    if (!isCurrent())
      return { status: "stale", data: null, reason: staleReason() };

    const receivedAt = options.now?.() ?? Date.now();
    await commitSync(
      options.db,
      profileKey,
      {
        invalidations: response.invalidations,
        candidates: response.candidates,
        cursors: settleCursors(cursors, response, {
          direction,
          reset: response.invalidations.resetReservoir,
        }),
        receivedAt,
      },
      isCurrent,
    );
    if (!isCurrent())
      return { status: "stale", data: null, reason: staleReason() };

    // Retention is local maintenance, not a reason to turn a successful server
    // response into an error. Keep it on the sync path so the bounds are real
    // in production rather than only in the unit-tested helper.
    try {
      await sweep(options.db, profileKey, receivedAt);
    } catch {
      // The next successful sync gets another chance; the feed still has a
      // valid committed response to render.
    }

    return { status: "success", data: response };
  } catch (error) {
    if (!isCurrent())
      return { status: "stale", data: null, reason: staleReason() };
    return isOfflineError(error)
      ? { status: "offline", data: null, error }
      : { status: "error", data: null, error };
  }
}

function isOfflineError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "offline";
}
