// §18.3, the parts of it that live in SQLite.
//
// Real `bun:sqlite` throughout — the point of `AlgorithmDatabase` is that these
// assertions are about statements that will run unchanged on a phone, not about
// a stub agreeing with the code that calls it.

import { describe, expect, test } from "bun:test";
import {
  commitSync,
  countFreshCandidates,
  countLaneInventory,
  deliveryReasonKey,
  markDismissed,
  markShown,
  mergeCandidates,
  readCandidates,
  readCursors,
  readRecentPostIds,
  removeAuthors,
  removePosts,
  writeCursors,
  updateCandidatePost,
} from "./reservoir";
import {
  createTestDatabase,
  makeCandidate,
  makeCursors,
  makePost,
  noInvalidations,
} from "./test-helpers";
import type { AlgorithmDatabase } from "./types";

const A = "account:u_a";
const B = "account:u_b";
const CUP = "cup_daily";
const OTHER_CUP = "cup_evening";
const NOW = 1_785_916_800_000;
const WINDOW = 48 * 60 * 60 * 1000;

function read(
  db: AlgorithmDatabase,
  profileKey: string,
  cupId = CUP,
  limit = 50,
) {
  return readCandidates(db, profileKey, {
    cupId,
    limit,
    now: NOW,
    windowMs: WINDOW,
  });
}

describe("merging candidates", () => {
  test("stores one body and every reason for a post that arrived on two lanes", async () => {
    const db = await createTestDatabase();
    const post = makePost();

    await mergeCandidates(
      db,
      A,
      [
        makeCandidate(post, [
          { kind: "following", label: "@someone@example.social" },
        ]),
      ],
      NOW,
    );
    await mergeCandidates(
      db,
      A,
      [
        makeCandidate(post, [
          { kind: "subscribed_source", sourceId: "tag:example.social:coffee" },
        ]),
      ],
      NOW,
    );

    const bodies = await db.getFirstAsync<{ count: number }>(
      "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
      [A],
    );
    expect(bodies?.count).toBe(1);

    const entries = await read(db, A);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.deliveryReasons).toHaveLength(2);
    expect(
      entries[0]?.deliveryReasons.map((reason) => reason.kind).sort(),
    ).toEqual(["following", "subscribed_source"]);
  });

  test("re-delivery down the same lane does not accumulate identical reasons", async () => {
    const db = await createTestDatabase();
    const post = makePost();
    const reason = { kind: "explore" } as const;

    await mergeCandidates(db, A, [makeCandidate(post, [reason])], NOW);
    await mergeCandidates(db, A, [makeCandidate(post, [reason])], NOW + 1000);

    const entries = await read(db, A);
    expect(entries[0]?.deliveryReasons).toEqual([reason]);
  });

  test("re-delivery refreshes the body but not the arrival clock", async () => {
    const db = await createTestDatabase();
    const post = makePost({ text: "第一版" });

    await mergeCandidates(db, A, [makeCandidate(post)], NOW - 1000);
    await mergeCandidates(
      db,
      A,
      [makeCandidate({ ...post, text: "第二版" })],
      NOW,
    );

    const entries = await read(db, A);
    expect(entries[0]?.post.text).toBe("第二版");
    // A post that keeps being re-supplied must still age out on schedule.
    expect(entries[0]?.receivedAt).toBe(NOW - 1000);
  });

  test("updates one profile's candidate body without changing its reasons or arrival clock", async () => {
    const db = await createTestDatabase();
    const original = makePost({
      id: "p_shared",
      author: { handle: "原作者", id: "u_original" },
      createdAt: NOW - 5000,
      text: "原本的文字",
    });
    const otherProfilePost = makePost({
      ...original,
      author: { handle: "另一個作者", id: "u_other" },
      createdAt: NOW - 4000,
      text: "另一個 profile 的文字",
    });
    const reasons = [
      { kind: "following", label: "@someone@example.social" },
      { kind: "explore" },
    ] as const;

    await mergeCandidates(
      db,
      A,
      [makeCandidate(original, [...reasons])],
      NOW - 1000,
    );
    await mergeCandidates(
      db,
      B,
      [
        makeCandidate(otherProfilePost, [
          { kind: "subscribed_source", sourceId: "tag:example.social:coffee" },
        ]),
      ],
      NOW - 2000,
    );

    const edited = {
      ...original,
      author: { handle: "編輯後作者", id: "u_edited" },
      createdAt: NOW + 1000,
      text: "編輯後的文字",
    };
    await updateCandidatePost(db, A, edited);

    const stored = await db.getFirstAsync<{
      author_id: string;
      body: string;
      created_at: number;
      received_at: number;
    }>(
      "SELECT author_id, body, created_at, received_at FROM candidates WHERE profile_key = ? AND post_id = ?",
      [A, original.id],
    );
    expect(stored?.author_id).toBe(edited.author.id);
    expect(stored?.created_at).toBe(edited.createdAt);
    expect(stored?.received_at).toBe(NOW - 1000);
    expect(JSON.parse(stored?.body ?? "{}")).toMatchObject({
      text: edited.text,
      author: edited.author,
      createdAt: edited.createdAt,
    });

    const updated = await read(db, A);
    expect(updated[0]?.post).toMatchObject({
      id: original.id,
      author: edited.author,
      createdAt: edited.createdAt,
      text: edited.text,
    });
    expect(updated[0]?.deliveryReasons).toHaveLength(reasons.length);
    expect(updated[0]?.deliveryReasons).toEqual(
      expect.arrayContaining([...reasons]),
    );
    expect(updated[0]?.receivedAt).toBe(NOW - 1000);

    const otherProfile = await read(db, B);
    expect(otherProfile[0]?.post).toMatchObject({
      id: otherProfilePost.id,
      author: otherProfilePost.author,
      createdAt: otherProfilePost.createdAt,
      text: otherProfilePost.text,
    });
    expect(otherProfile[0]?.deliveryReasons).toEqual([
      { kind: "subscribed_source", sourceId: "tag:example.social:coffee" },
    ]);
    expect(otherProfile[0]?.receivedAt).toBe(NOW - 2000);
  });

  test("reason keys separate two sources but collapse two explores", () => {
    expect(deliveryReasonKey({ kind: "explore" })).toBe(
      deliveryReasonKey({ kind: "explore" }),
    );
    expect(
      deliveryReasonKey({ kind: "subscribed_source", sourceId: "a" }),
    ).not.toBe(deliveryReasonKey({ kind: "subscribed_source", sourceId: "b" }));
  });
});

describe("profile isolation (§6.1)", () => {
  test("profile A cannot read profile B candidates, reasons or history", async () => {
    const db = await createTestDatabase();
    const mine = makePost();
    const theirs = makePost();

    await mergeCandidates(db, A, [makeCandidate(mine)], NOW);
    await mergeCandidates(db, B, [makeCandidate(theirs)], NOW);

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      mine.id,
    ]);
    expect((await read(db, B)).map((entry) => entry.post.id)).toEqual([
      theirs.id,
    ]);

    // B marking it shown must not spend A's copy of a *different* post, and
    // must not spend the same post id in A's namespace either.
    await mergeCandidates(db, B, [makeCandidate(mine)], NOW);
    await markShown(db, B, CUP, [mine.id], NOW);

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      mine.id,
    ]);
    expect(await countFreshCandidates(db, A, CUP, WINDOW, NOW)).toBe(1);
    expect(await countFreshCandidates(db, B, CUP, WINDOW, NOW)).toBe(1);
  });

  test("cursors are per profile", async () => {
    const db = await createTestDatabase();
    await writeCursors(
      db,
      A,
      makeCursors({
        cursor: {
          channels: null,
          explore: null,
          following: "a-following",
          policy: "a-policy",
        },
      }),
      NOW,
    );

    expect((await readCursors(db, A)).following.cursor).toBe("a-following");
    expect((await readCursors(db, B)).following.cursor).toBeNull();
  });

  test("embeddings are per profile", async () => {
    const db = await createTestDatabase();
    for (const profileKey of [A, B]) {
      await db.runAsync(
        `INSERT INTO post_embeddings
           (profile_key, post_id, model_version, dimension, embedding, computed_at)
         VALUES (?, 'p_shared', 'v1', 2, ?, ?)`,
        [profileKey, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), NOW],
      );
    }

    await db.runAsync("DELETE FROM post_embeddings WHERE profile_key = ?", [A]);
    const remaining = await db.getAllAsync<{ profile_key: string }>(
      "SELECT profile_key FROM post_embeddings",
    );
    expect(remaining.map((row) => row.profile_key)).toEqual([B]);
  });

  test("removing a post in one profile leaves the other profile holding it", async () => {
    const db = await createTestDatabase();
    const post = makePost();
    await mergeCandidates(db, A, [makeCandidate(post)], NOW);
    await mergeCandidates(db, B, [makeCandidate(post)], NOW);

    await removePosts(db, A, [post.id]);

    expect(await read(db, A)).toHaveLength(0);
    expect(await read(db, B)).toHaveLength(1);
  });
});

describe("commitSync (§6.3)", () => {
  test("applies invalidations before the merge, so a post delivered and deleted in the same response is absent", async () => {
    const db = await createTestDatabase();
    const kept = makePost();
    const withdrawn = makePost();

    await commitSync(db, A, {
      candidates: [makeCandidate(kept), makeCandidate(withdrawn)],
      cursors: makeCursors(),
      invalidations: { ...noInvalidations(), postIds: [withdrawn.id] },
      receivedAt: NOW,
    });

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      kept.id,
    ]);
  });

  test("a newly blocked author is withdrawn even when the same response delivers them", async () => {
    const db = await createTestDatabase();
    const blocked = makePost({
      author: { handle: "吵架的水豚", id: "u_loud" },
    });
    const alsoBlocked = makePost({
      author: { handle: "吵架的水豚", id: "u_loud" },
    });
    const fine = makePost();

    await mergeCandidates(db, A, [makeCandidate(alsoBlocked)], NOW);
    await commitSync(db, A, {
      candidates: [makeCandidate(blocked), makeCandidate(fine)],
      cursors: makeCursors(),
      invalidations: { ...noInvalidations(), authorIds: ["u_loud"] },
      receivedAt: NOW,
    });

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      fine.id,
    ]);
  });

  test("advances every cursor, including policy", async () => {
    const db = await createTestDatabase();
    await commitSync(db, A, {
      candidates: [],
      cursors: makeCursors({
        coveredSince: { channels: 5, explore: null, following: 7 },
        cursor: { channels: "c", explore: null, following: "f", policy: "p" },
        exhausted: { channels: false, explore: true, following: false },
      }),
      invalidations: noInvalidations(),
      receivedAt: NOW,
    });

    const cursors = await readCursors(db, A);
    expect(cursors.following).toEqual({
      coveredSince: 7,
      cursor: "f",
      exhausted: false,
      updatedAt: NOW,
    });
    expect(cursors.explore.exhausted).toBe(true);
    expect(cursors.explore.cursor).toBeNull();
    expect(cursors.policy.cursor).toBe("p");
    // Policy is not a lane: nothing to run out of, no window to have reached.
    expect(cursors.policy.exhausted).toBe(false);
    expect(cursors.policy.coveredSince).toBeNull();
  });

  test("rolls the whole sync back when any part of it fails", async () => {
    const db = await createTestDatabase();
    const existing = makePost();
    await mergeCandidates(db, A, [makeCandidate(existing)], NOW);
    await writeCursors(
      db,
      A,
      makeCursors({
        cursor: {
          channels: null,
          explore: null,
          following: "before",
          policy: null,
        },
      }),
      NOW,
    );

    const broken = makeCandidate(makePost());
    // A post id SQLite cannot bind: the merge throws part-way through.
    (broken.post as { id: unknown }).id = { nope: true };

    await expect(
      commitSync(db, A, {
        candidates: [broken],
        cursors: makeCursors({
          cursor: {
            channels: null,
            explore: null,
            following: "after",
            policy: null,
          },
        }),
        invalidations: { ...noInvalidations(), postIds: [existing.id] },
        receivedAt: NOW,
      }),
    ).rejects.toThrow();

    // Neither the withdrawal nor the cursor advance survived: the next sync
    // retries the same request rather than skipping past a hole.
    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      existing.id,
    ]);
    expect((await readCursors(db, A)).following.cursor).toBe("before");
  });

  test("resetReservoir clears and reseeds from the same response, atomically", async () => {
    const db = await createTestDatabase();
    const stale = makePost();
    await mergeCandidates(db, A, [makeCandidate(stale)], NOW);
    await markShown(db, A, CUP, [stale.id], NOW);
    await db.runAsync(
      `INSERT INTO post_embeddings
         (profile_key, post_id, model_version, dimension, embedding, computed_at)
       VALUES (?, ?, 'v1', 2, ?, ?)`,
      [A, stale.id, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), NOW],
    );

    const fresh = makePost();
    await commitSync(db, A, {
      candidates: [makeCandidate(fresh)],
      cursors: makeCursors({
        cursor: {
          channels: null,
          explore: null,
          following: null,
          policy: "reset",
        },
      }),
      invalidations: { authorIds: [], postIds: [], resetReservoir: true },
      receivedAt: NOW,
    });

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      fresh.id,
    ]);

    for (const table of [
      "candidate_reasons",
      "cup_history",
      "post_embeddings",
    ]) {
      const row = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM ${table} WHERE profile_key = ? AND post_id = ?`,
        [A, stale.id],
      );
      expect(row?.count).toBe(0);
    }
    expect((await readCursors(db, A)).policy.cursor).toBe("reset");
  });

  test("resetReservoir leaves another profile untouched", async () => {
    const db = await createTestDatabase();
    const theirs = makePost();
    await mergeCandidates(db, B, [makeCandidate(theirs)], NOW);

    await commitSync(db, A, {
      candidates: [],
      cursors: makeCursors(),
      invalidations: { authorIds: [], postIds: [], resetReservoir: true },
      receivedAt: NOW,
    });

    expect(await read(db, B)).toHaveLength(1);
  });
});

describe("reading candidates", () => {
  test("excludes what this cup has shown or dismissed, and only this cup", async () => {
    const db = await createTestDatabase();
    const shown = makePost();
    const dismissed = makePost();
    const unseen = makePost();
    await mergeCandidates(
      db,
      A,
      [makeCandidate(shown), makeCandidate(dismissed), makeCandidate(unseen)],
      NOW,
    );

    await markShown(db, A, CUP, [shown.id], NOW);
    await markDismissed(db, A, CUP, [dismissed.id], NOW);

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      unseen.id,
    ]);
    // §6.1: cups share the reservoir and disagree only about what they spent.
    expect(
      (await read(db, A, OTHER_CUP)).map((entry) => entry.post.id).sort(),
    ).toEqual([shown.id, dismissed.id, unseen.id].sort());
  });

  test("excludes anything that arrived outside the window", async () => {
    const db = await createTestDatabase();
    const recent = makePost();
    const old = makePost();
    await mergeCandidates(db, A, [makeCandidate(recent)], NOW - 1000);
    await mergeCandidates(db, A, [makeCandidate(old)], NOW - WINDOW - 1);

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      recent.id,
    ]);
  });

  test("orders freshest first and honours the limit deterministically", async () => {
    const db = await createTestDatabase();
    const posts = [
      makePost({ createdAt: NOW - 3000, id: "p_old" }),
      makePost({ createdAt: NOW - 1000, id: "p_new" }),
      makePost({ createdAt: NOW - 2000, id: "p_mid" }),
    ];
    await mergeCandidates(
      db,
      A,
      posts.map((post) => makeCandidate(post)),
      NOW,
    );

    const first = await readCandidates(db, A, {
      cupId: CUP,
      limit: 2,
      now: NOW,
      windowMs: WINDOW,
    });
    const again = await readCandidates(db, A, {
      cupId: CUP,
      limit: 2,
      now: NOW,
      windowMs: WINDOW,
    });

    expect(first.map((entry) => entry.post.id)).toEqual(["p_new", "p_mid"]);
    expect(again.map((entry) => entry.post.id)).toEqual(
      first.map((entry) => entry.post.id),
    );
  });

  test("supports a stable offset for scanning beyond locally filtered rows", async () => {
    const db = await createTestDatabase();
    const posts = [
      makePost({ createdAt: NOW - 1000, id: "p_new" }),
      makePost({ createdAt: NOW - 2000, id: "p_mid" }),
      makePost({ createdAt: NOW - 3000, id: "p_old" }),
    ];
    await mergeCandidates(
      db,
      A,
      posts.map((post) => makeCandidate(post)),
      NOW,
    );

    const entries = await readCandidates(db, A, {
      cupId: CUP,
      limit: 1,
      offset: 1,
      now: NOW,
      windowMs: WINDOW,
    });

    expect(entries.map((entry) => entry.post.id)).toEqual(["p_mid"]);
  });

  test("keeps every reason on the last post inside the limit", async () => {
    const db = await createTestDatabase();
    const boundary = makePost({ createdAt: NOW - 2000 });
    await mergeCandidates(
      db,
      A,
      [
        makeCandidate(makePost({ createdAt: NOW - 1000 })),
        makeCandidate(boundary, [
          { kind: "following", label: "@a@example.social" },
          { kind: "explore" },
          { kind: "subscribed_source", sourceId: "tag:example.social:cat" },
        ]),
        makeCandidate(makePost({ createdAt: NOW - 3000 })),
      ],
      NOW,
    );

    const entries = await readCandidates(db, A, {
      cupId: CUP,
      limit: 2,
      now: NOW,
      windowMs: WINDOW,
    });
    expect(entries).toHaveLength(2);
    // The join-with-a-limit bug: the boundary post keeps all three reasons.
    expect(entries[1]?.deliveryReasons).toHaveLength(3);
  });

  test("drops a malformed body instead of crashing the read", async () => {
    const db = await createTestDatabase();
    const good = makePost();
    await mergeCandidates(db, A, [makeCandidate(good)], NOW);
    await db.runAsync(
      `INSERT INTO candidates (profile_key, post_id, author_id, body, created_at, received_at)
       VALUES (?, 'p_broken', 'u_x', '{"id": "p_broken", not json', ?, ?)`,
      [A, NOW, NOW],
    );
    await db.runAsync(
      `INSERT INTO candidates (profile_key, post_id, author_id, body, created_at, received_at)
       VALUES (?, 'p_wrong_shape', 'u_x', '{"id": 12}', ?, ?)`,
      [A, NOW, NOW],
    );

    const entries = await read(db, A);
    expect(entries.map((entry) => entry.post.id)).toEqual([good.id]);
  });

  test("drops a malformed reason but keeps the post", async () => {
    const db = await createTestDatabase();
    const post = makePost();
    await mergeCandidates(
      db,
      A,
      [makeCandidate(post, [{ kind: "explore" }])],
      NOW,
    );
    await db.runAsync(
      `INSERT INTO candidate_reasons (profile_key, post_id, reason_key, reason)
       VALUES (?, ?, 'broken', 'not json at all')`,
      [A, post.id],
    );

    const entries = await read(db, A);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.deliveryReasons).toEqual([{ kind: "explore" }]);
  });

  test("drops a post when every stored delivery reason is malformed", async () => {
    const db = await createTestDatabase();
    const post = makePost();
    await mergeCandidates(
      db,
      A,
      [makeCandidate(post, [{ kind: "explore" }])],
      NOW,
    );
    await db.runAsync(
      `DELETE FROM candidate_reasons WHERE profile_key = ? AND post_id = ?`,
      [A, post.id],
    );
    await db.runAsync(
      `INSERT INTO candidate_reasons (profile_key, post_id, reason_key, reason)
       VALUES (?, ?, 'broken', 'not json at all')`,
      [A, post.id],
    );

    expect(await read(db, A)).toEqual([]);
  });

  test("costs two statements whatever the size of the page", async () => {
    const db = await createTestDatabase();
    await mergeCandidates(
      db,
      A,
      Array.from({ length: 40 }, () =>
        makeCandidate(makePost(), [
          { kind: "explore" },
          { kind: "following", label: "@a@example.social" },
        ]),
      ),
      NOW,
    );

    let statements = 0;
    const counted: AlgorithmDatabase = {
      ...db,
      getAllAsync(source, params) {
        statements += 1;
        return db.getAllAsync(source, params);
      },
      getFirstAsync(source, params) {
        statements += 1;
        return db.getFirstAsync(source, params);
      },
    };

    const entries = await readCandidates(counted, A, {
      cupId: CUP,
      limit: 40,
      now: NOW,
      windowMs: WINDOW,
    });

    expect(entries).toHaveLength(40);
    expect(entries.every((entry) => entry.deliveryReasons.length === 2)).toBe(
      true,
    );
    // Bodies, then reasons for exactly those ids. Not one round trip per post —
    // the 500-candidate budget in §18.5 is a per-sync budget, not a per-post one.
    expect(statements).toBe(2);
  });

  test("a non-positive limit reads nothing at all", async () => {
    const db = await createTestDatabase();
    await mergeCandidates(db, A, [makeCandidate(makePost())], NOW);
    expect(
      await readCandidates(db, A, {
        cupId: CUP,
        limit: 0,
        now: NOW,
        windowMs: WINDOW,
      }),
    ).toEqual([]);
  });
});

describe("sync inventory helpers", () => {
  test("counts raw unspent candidates once per delivery lane", async () => {
    const db = await createTestDatabase();
    const following = makePost({ id: "p_following" });
    const channel = makePost({ id: "p_channel" });
    const explore = makePost({ id: "p_explore" });
    const mixed = makePost({ id: "p_mixed" });

    await mergeCandidates(
      db,
      A,
      [
        makeCandidate(following, [
          { kind: "following", label: "@a@example.social" },
        ]),
        makeCandidate(channel, [
          { kind: "subscribed_source", sourceId: "tag:example.social:coffee" },
        ]),
        makeCandidate(explore),
        makeCandidate(mixed, [
          { kind: "following", label: "@a@example.social" },
          { kind: "explore" },
        ]),
      ],
      NOW,
    );
    await markShown(db, A, CUP, [following.id], NOW);

    expect(await countLaneInventory(db, A, CUP, WINDOW, NOW)).toEqual({
      following: 1,
      channels: 1,
      explore: 2,
    });
  });

  test("reads only a bounded, newest-first exclude list for one profile", async () => {
    const db = await createTestDatabase();
    const first = makePost({ id: "p_first" });
    const second = makePost({ id: "p_second" });
    const third = makePost({ id: "p_third" });
    await mergeCandidates(db, A, [makeCandidate(first)], NOW - 3000);
    await mergeCandidates(db, A, [makeCandidate(second)], NOW - 1000);
    await mergeCandidates(db, A, [makeCandidate(third)], NOW - 2000);
    await mergeCandidates(
      db,
      B,
      [makeCandidate(makePost({ id: "p_other" }))],
      NOW,
    );

    expect(
      await readRecentPostIds(db, A, { limit: 2, windowMs: WINDOW, now: NOW }),
    ).toEqual(["p_second", "p_third"]);
    expect(
      await readRecentPostIds(db, B, { limit: 2, windowMs: WINDOW, now: NOW }),
    ).toEqual(["p_other"]);
  });
});

describe("countFreshCandidates (§6.2, §21.2-15)", () => {
  test("counts raw candidates — hard filtering is not expressible here", async () => {
    const db = await createTestDatabase();
    // Posts an avoid rule would remove are indistinguishable to this layer:
    // there is no parameter for a recipe, which is what makes the threshold
    // unable to reflect one.
    await mergeCandidates(
      db,
      A,
      [
        makeCandidate(makePost({ text: "這篇會被避雷擋掉" })),
        makeCandidate(makePost({ text: "這篇不會" })),
      ],
      NOW,
    );

    expect(await countFreshCandidates(db, A, CUP, WINDOW, NOW)).toBe(2);
  });

  test("agrees with what the read can actually return", async () => {
    const db = await createTestDatabase();
    const shown = makePost();
    const dismissed = makePost();
    const stale = makePost();
    const fresh = makePost();
    await mergeCandidates(
      db,
      A,
      [makeCandidate(shown), makeCandidate(dismissed), makeCandidate(fresh)],
      NOW,
    );
    await mergeCandidates(db, A, [makeCandidate(stale)], NOW - WINDOW - 1);
    await markShown(db, A, CUP, [shown.id], NOW);
    await markDismissed(db, A, CUP, [dismissed.id], NOW);

    expect(await countFreshCandidates(db, A, CUP, WINDOW, NOW)).toBe(1);
    expect(await read(db, A)).toHaveLength(1);
  });
});

describe("history", () => {
  test("shown does not rewind, and dismissal overwrites it", async () => {
    const db = await createTestDatabase();
    const post = makePost();
    await mergeCandidates(db, A, [makeCandidate(post)], NOW);

    await markShown(db, A, CUP, [post.id], NOW);
    await markShown(db, A, CUP, [post.id], NOW + 5000);

    const first = await db.getFirstAsync<{ at: number; state: string }>(
      "SELECT at, state FROM cup_history WHERE profile_key = ? AND cup_id = ? AND post_id = ?",
      [A, CUP, post.id],
    );
    expect(first).toEqual({ at: NOW, state: "shown" });

    await markDismissed(db, A, CUP, [post.id], NOW + 9000);
    const after = await db.getFirstAsync<{ at: number; state: string }>(
      "SELECT at, state FROM cup_history WHERE profile_key = ? AND cup_id = ? AND post_id = ?",
      [A, CUP, post.id],
    );
    expect(after).toEqual({ at: NOW + 9000, state: "dismissed" });

    // And a late batch claiming it was shown does not promote it back.
    await markShown(db, A, CUP, [post.id], NOW + 10_000);
    const final = await db.getFirstAsync<{ state: string }>(
      "SELECT state FROM cup_history WHERE profile_key = ? AND cup_id = ? AND post_id = ?",
      [A, CUP, post.id],
    );
    expect(final?.state).toBe("dismissed");
  });
});

describe("withdrawal", () => {
  test("removePosts reaches reasons, history and the inbox", async () => {
    const db = await createTestDatabase();
    const post = makePost();
    await mergeCandidates(db, A, [makeCandidate(post)], NOW);
    await markShown(db, A, CUP, [post.id], NOW);
    await db.runAsync(
      `INSERT INTO inbox_items (profile_key, post_id, cup_ids, primary_cup_id, created_at)
       VALUES (?, ?, '["cup_daily"]', ?, ?)`,
      [A, post.id, CUP, NOW],
    );

    await removePosts(db, A, [post.id]);

    for (const table of [
      "candidates",
      "candidate_reasons",
      "cup_history",
      "inbox_items",
    ]) {
      const row = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM ${table} WHERE profile_key = ?`,
        [A],
      );
      expect(row?.count).toBe(0);
    }
  });

  test("removeAuthors removes every post by that author and leaves the rest", async () => {
    const db = await createTestDatabase();
    const loud = { handle: "大聲的水豚", id: "u_loud" };
    const first = makePost({ author: loud });
    const second = makePost({ author: loud });
    const other = makePost();
    await mergeCandidates(
      db,
      A,
      [makeCandidate(first), makeCandidate(second), makeCandidate(other)],
      NOW,
    );

    await removeAuthors(db, A, ["u_loud"]);

    expect((await read(db, A)).map((entry) => entry.post.id)).toEqual([
      other.id,
    ]);
    const reasons = await db.getAllAsync<{ post_id: string }>(
      "SELECT post_id FROM candidate_reasons WHERE profile_key = ?",
      [A],
    );
    expect(reasons.map((row) => row.post_id)).toEqual([other.id]);
  });

  test("withdrawing nothing is not a full wipe", async () => {
    const db = await createTestDatabase();
    await mergeCandidates(db, A, [makeCandidate(makePost())], NOW);

    await removePosts(db, A, []);
    await removeAuthors(db, A, []);

    expect(await read(db, A)).toHaveLength(1);
  });
});
