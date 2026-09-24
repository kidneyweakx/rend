// §15.2 / A13 / A14 against real SQLite: no match no item, new and unshown
// only, six hours per cup, one item per post, avoids apply, and a later sync
// backfills what an earlier one missed.

import { describe, expect, test } from "bun:test";
import {
  createDefaultCup,
  type AvoidRule,
  type Cup,
  type CupsState,
  type Post,
  type Topping,
} from "@repo/core";
import { readInboxItems } from "../algorithm/inbox";
import { setInfoSubscription } from "../algorithm/info-subscriptions";
import { markShown, mergeCandidates } from "../algorithm/reservoir";
import { createTestDatabase, makeCandidate, makePost } from "../algorithm/test-helpers";
import type { AlgorithmDatabase } from "../algorithm/types";
import {
  backfillInbox,
  backfillInboxItems,
  INBOX_CUP_INTERVAL_MS,
  matchesTopping,
} from "./generate";

const A = "account:u_a";
const NOW = 1_800_000_000_000;

const coffee: Topping = {
  createdBy: "user",
  id: "coffee",
  kind: "semantic",
  label: "咖啡",
  strength: "normal",
  target: "咖啡",
};

function cupWith(id: string, order: number, toppings: Topping[]): Cup {
  return { ...createDefaultCup({ id, name: id, now: NOW }), order, toppings };
}

function oneCup(toppings: Topping[] = [coffee]): CupsState {
  return { activeCupId: "cup_a", cups: [cupWith("cup_a", 0, toppings)] };
}

function coffeePost(id: string, overrides: Partial<Post> = {}): Post {
  return makePost({ createdAt: NOW, id, text: `${id} 今天喝咖啡`, ...overrides });
}

async function subscribe(db: AlgorithmDatabase, cups: CupsState, cupId = "cup_a", at = NOW - 1000) {
  await setInfoSubscription(db, A, cups, { cupId, enabled: true, now: at, toppingId: "coffee" });
}

function run(db: AlgorithmDatabase, cups: CupsState, now = NOW, avoids: AvoidRule[] = []) {
  return backfillInbox(db, A, { avoids, cups, mode: "normal", now });
}

describe("backfillInbox", () => {
  test("no subscription, no match: no item (A13)", async () => {
    const db = await createTestDatabase();
    const cups = oneCup();
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p1"))], NOW);

    expect(await run(db, cups)).toBe(0);

    await subscribe(db, cups);
    await mergeCandidates(db, A, [makeCandidate(makePost({ id: "p_tea", text: "喝茶" }))], NOW);
    await db.runAsync("DELETE FROM candidates WHERE post_id = 'p1'");
    expect(await run(db, cups)).toBe(0);
    expect(await readInboxItems(db, A)).toEqual([]);
  });

  test("only new and unshown posts, and it remembers why", async () => {
    const db = await createTestDatabase();
    const cups = oneCup();
    await subscribe(db, cups, "cup_a", NOW - 1000);
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p_before"))], NOW - 5000);
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p_seen"))], NOW);
    await markShown(db, A, "cup_a", ["p_seen"], NOW);
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p_new"))], NOW);

    expect(await run(db, cups)).toBe(1);
    const [item] = await readInboxItems(db, A);
    expect(item?.postId).toBe("p_new");
    expect(item?.matched).toEqual([{ cupId: "cup_a", label: "咖啡", toppingId: "coffee" }]);
    expect(item?.post?.text).toContain("咖啡");
  });

  test("at most one item per cup per six hours, then backfills on a later sync (A14)", async () => {
    const db = await createTestDatabase();
    const cups = oneCup();
    await subscribe(db, cups);
    await mergeCandidates(
      db,
      A,
      [makeCandidate(coffeePost("p1")), makeCandidate(coffeePost("p2"))],
      NOW,
    );

    expect(await run(db, cups, NOW)).toBe(1);
    expect(await run(db, cups, NOW + 60_000)).toBe(0);
    expect(await run(db, cups, NOW + INBOX_CUP_INTERVAL_MS)).toBe(1);
    const ids = (await readInboxItems(db, A)).map((item) => item.postId).sort();
    expect(ids).toEqual(["p1", "p2"]);
  });

  test("avoids apply to the inbox exactly as to the feed", async () => {
    const db = await createTestDatabase();
    const cups = oneCup();
    await subscribe(db, cups);
    await mergeCandidates(
      db,
      A,
      [makeCandidate(coffeePost("p_loud", { author: { handle: "吵", id: "u_loud" } }))],
      NOW,
    );

    const inserted = await run(db, cups, NOW, [
      { createdAt: NOW, id: "avoid", kind: "author", target: "u_loud" },
    ]);
    expect(inserted).toBe(0);
  });

  test("night mode keeps non-food posts out", async () => {
    const db = await createTestDatabase();
    const cups = oneCup();
    await subscribe(db, cups);
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p_day", { category: "soft_daily" }))], NOW);

    expect(await backfillInbox(db, A, { avoids: [], cups, mode: "night_snack", now: NOW })).toBe(0);
  });

  test("two cups picking the same post make one item that records both", async () => {
    const db = await createTestDatabase();
    const cups: CupsState = {
      activeCupId: "cup_a",
      cups: [cupWith("cup_a", 0, [coffee]), cupWith("cup_b", 1, [coffee])],
    };
    await subscribe(db, cups, "cup_a");
    await subscribe(db, cups, "cup_b");
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p1"))], NOW);

    expect(await run(db, cups)).toBe(1);
    const [item] = await readInboxItems(db, A);
    expect(item?.cupIds).toEqual(["cup_a", "cup_b"]);
    expect(["cup_a", "cup_b"]).toContain(item?.primaryCupId ?? "");
  });
});

describe("matchesTopping", () => {
  test("exact author, exact text or topic — no cosine", () => {
    const post = makePost({ author: { handle: "貓", id: "u_cat" }, text: "今天", topics: ["手沖咖啡"] });
    expect(matchesTopping(post, coffee)).toBe(true);
    expect(matchesTopping(post, { ...coffee, target: "茶" })).toBe(false);
    expect(matchesTopping(post, { ...coffee, kind: "person", target: "u_cat" })).toBe(true);
  });
});

describe("backfillInboxItems", () => {
  test("returns exactly the items it created, and nothing on a pass that made none", async () => {
    const db = await createTestDatabase();
    const cups = oneCup();
    await subscribe(db, cups);
    await mergeCandidates(db, A, [makeCandidate(coffeePost("p1"))], NOW);

    const first = await backfillInboxItems(db, A, { avoids: [], cups, mode: "normal", now: NOW });
    expect(first.map((item) => item.post.id)).toEqual(["p1"]);
    expect(first[0]?.matched).toEqual([{ cupId: "cup_a", label: "咖啡", toppingId: "coffee" }]);

    // Nothing new for a wake to alert about.
    expect(
      await backfillInboxItems(db, A, {
        avoids: [],
        cups,
        mode: "normal",
        now: NOW + INBOX_CUP_INTERVAL_MS,
      }),
    ).toEqual([]);
  });
});
