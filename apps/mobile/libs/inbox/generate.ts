// Which posts become inbox items (§15.2).
//
// Runs after a candidate sync, entirely on this device, against the reservoir
// that sync just filled. The rules, each of which is a line in §15.2:
//
// - only 「新且尚未顯示」: unshown and undismissed in that cup, and arrived after
//   the bell for that topping was turned on;
// - ranked by the cup's own pipeline first, so avoids, sweetness 0 and night
//   mode apply to the inbox exactly as they apply to the feed — an avoided post
//   must not come back through the side door;
// - at most one item per cup per six hours;
// - one item per post per device; a post several cups picked is one item that
//   remembers every such cup and deep-links to the one that scored it highest;
// - **no match, no item.** Nothing is scheduled "just in case" (A13).
//
// ## What counts as a match
//
// An exact one: the author for a person topping, core's own format test for a
// format topping, and the target's text in the post or its topics for a
// semantic topping. Not a cosine — the ranker only ever uses cosines relatively
// (§11.3), and "is this worth interrupting you for" is a yes/no that a relative
// score cannot answer without inventing a threshold. So 「咖啡」 matches posts
// that say 咖啡, and the item says that is why.
//
// That is also why this runs without the embedding model: nothing here would
// read a vector, and waking ONNX after every sync to not use it is a battery
// cost with no answer attached.

import {
  normalizeTarget,
  type AvoidRule,
  type Cup,
  type CupsState,
  type FeedMode,
  type InfoSubscription,
  type Post,
  type Topping,
} from "@repo/core";
import { readInfoSubscriptions } from "../algorithm/info-subscriptions";
import {
  insertInboxItemsReturning,
  readInboxPostIds,
  readLatestInboxAtByCup,
  type InboxMatch,
  type NewInboxItem,
} from "../algorithm/inbox";
import { readCandidates } from "../algorithm/reservoir";
import { CANDIDATE_WINDOW_MS } from "../algorithm/retention";
import type { AlgorithmDatabase, ReservoirEntry } from "../algorithm/types";
import { formatTargetsOf } from "../feedback/post-feedback";
import { runLocalPipeline } from "../feed/local-pipeline";

/** §15.2 「每杯每 6 小時最多產生一個 inbox item」. */
export const INBOX_CUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * How much unshown inventory is considered per cup. The reservoir's own read
 * window; more than this is more than a person would scroll to anyway.
 */
export const INBOX_SCAN_LIMIT = 300;

export interface InboxPlanInput {
  cups: CupsState;
  avoids: readonly AvoidRule[];
  subscriptions: readonly InfoSubscription[];
  /** Per cup: fresh candidates that cup has neither shown nor dismissed. */
  entriesByCup: ReadonlyMap<string, readonly ReservoirEntry[]>;
  /** Posts that already have an item on this device. */
  existingPostIds: ReadonlySet<string>;
  /** Per cup: when it last took part in an item. */
  latestByCup: ReadonlyMap<string, number>;
  mode: FeedMode;
  now: number;
}

interface CupMatch {
  post: Post;
  toppings: Topping[];
  score: number;
}

export async function planInboxItems(
  input: InboxPlanInput,
): Promise<NewInboxItem[]> {
  const orderedCups = [...input.cups.cups].sort((a, b) => a.order - b.order);
  const matchesByCup = new Map<string, CupMatch[]>();

  for (const cup of orderedCups) {
    const subscribed = subscribedToppings(cup, input.subscriptions);
    if (subscribed.length === 0) continue;
    const latest = input.latestByCup.get(cup.id);
    if (latest !== undefined && input.now - latest < INBOX_CUP_INTERVAL_MS) {
      continue;
    }

    const entries = input.entriesByCup.get(cup.id) ?? [];
    const earliest = Math.min(...subscribed.map(({ since }) => since));
    const fresh = entries.filter((entry) => entry.receivedAt >= earliest);
    if (fresh.length === 0) continue;
    const receivedAt = new Map(fresh.map((entry) => [entry.post.id, entry.receivedAt]));

    // No adapter: see the header. Semantic toppings score zero here and the
    // order is freshness, softness, person and format — the rules ranker.
    const ranked = await runLocalPipeline(fresh, cup, {
      avoids: input.avoids,
      explain: true,
      mode: input.mode,
      now: input.now,
    });

    const matches: CupMatch[] = [];
    for (const post of ranked.ranked) {
      if (input.existingPostIds.has(post.id)) continue;
      const arrived = receivedAt.get(post.id) ?? 0;
      const toppings = subscribed
        .filter(({ since, topping }) => arrived >= since && matchesTopping(post, topping))
        .map(({ topping }) => topping);
      if (toppings.length === 0) continue;
      matches.push({
        post,
        toppings,
        score: ranked.explanations.get(post.id)?.score ?? Number.NEGATIVE_INFINITY,
      });
    }
    if (matches.length > 0) matchesByCup.set(cup.id, matches);
  }

  // Each eligible cup contributes its best match. Two cups choosing the same
  // post is one item that records both — 「若同時命中多杯，item 保存 matched
  // cup ids」. A cup whose best is a *different* post is not added to this one
  // even if it also matches: joining an item counts against that cup's six
  // hours, and it already spent them on its own.
  const chosen = new Map<string, { post: Post; cups: { cup: Cup; match: CupMatch }[] }>();
  for (const cup of orderedCups) {
    const best = matchesByCup.get(cup.id)?.[0];
    if (!best) continue;
    const entry = chosen.get(best.post.id) ?? { post: best.post, cups: [] };
    entry.cups.push({ cup, match: best });
    chosen.set(best.post.id, entry);
  }

  return [...chosen.values()].map(({ post, cups }) => {
    const primary = cups.reduce((best, item) =>
      item.match.score > best.match.score ||
      (item.match.score === best.match.score && item.cup.order < best.cup.order)
        ? item
        : best,
    );
    const matched: InboxMatch[] = cups.flatMap(({ cup, match }) =>
      match.toppings.map((topping) => ({
        cupId: cup.id,
        toppingId: topping.id,
        label: topping.label,
      })),
    );
    return {
      post,
      cupIds: cups.map(({ cup }) => cup.id),
      primaryCupId: primary.cup.id,
      matched,
      createdAt: input.now,
    };
  });
}

function subscribedToppings(
  cup: Cup,
  subscriptions: readonly InfoSubscription[],
): { topping: Topping; since: number }[] {
  return subscriptions.flatMap((subscription) => {
    if (subscription.cupId !== cup.id) return [];
    const topping = cup.toppings.find((item) => item.id === subscription.toppingId);
    return topping ? [{ topping, since: subscription.createdAt }] : [];
  });
}

/** The exact match described in the header. Exported for the tests. */
export function matchesTopping(post: Post, topping: Topping): boolean {
  if (topping.kind === "person") {
    return (
      topping.target.trim().normalize("NFKC") ===
      post.author.id.trim().normalize("NFKC")
    );
  }
  if (topping.kind === "format") {
    return (formatTargetsOf(post) as string[]).includes(topping.target);
  }
  const target = normalizeTarget(topping.target);
  if (!target) return false;
  return (
    normalizeTarget(post.text).includes(target) ||
    post.topics.some((topic) => normalizeTarget(topic).includes(target))
  );
}

export interface InboxBackfillInput {
  cups: CupsState;
  avoids: readonly AvoidRule[];
  mode: FeedMode;
  now: number;
}

/**
 * Plan and store this profile's new items. Returns how many were inserted.
 *
 * Called after every successful foreground sync, which is what §15.2 means by
 * 「在每次前景 candidate sync 後補齊」: a post that arrived while nothing was
 * looking is still unshown, still in the window, and still gets its item the
 * next time the app is in front — there is no separate catch-up path to miss.
 */
export async function backfillInbox(
  db: AlgorithmDatabase,
  profileKey: string,
  input: InboxBackfillInput,
): Promise<number> {
  return (await backfillInboxItems(db, profileKey, input)).length;
}

/** `backfillInbox`, returning the items it created — what a wake alerts about. */
export async function backfillInboxItems(
  db: AlgorithmDatabase,
  profileKey: string,
  input: InboxBackfillInput,
): Promise<NewInboxItem[]> {
  const subscriptions = await readInfoSubscriptions(db, profileKey);
  if (subscriptions.length === 0) return [];

  const cupIds = new Set(subscriptions.map((subscription) => subscription.cupId));
  const entriesByCup = new Map<string, ReservoirEntry[]>();
  for (const cup of input.cups.cups) {
    if (!cupIds.has(cup.id)) continue;
    entriesByCup.set(
      cup.id,
      await readCandidates(db, profileKey, {
        cupId: cup.id,
        limit: INBOX_SCAN_LIMIT,
        now: input.now,
        windowMs: CANDIDATE_WINDOW_MS,
      }),
    );
  }

  const items = await planInboxItems({
    avoids: input.avoids,
    cups: input.cups,
    entriesByCup,
    existingPostIds: await readInboxPostIds(db, profileKey),
    latestByCup: await readLatestInboxAtByCup(
      db,
      profileKey,
      input.now - INBOX_CUP_INTERVAL_MS,
    ),
    mode: input.mode,
    now: input.now,
    subscriptions,
  });
  if (items.length === 0) return [];
  return insertInboxItemsReturning(db, profileKey, items);
}
