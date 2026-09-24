import { describe, expect, test } from "bun:test";
import type {
  CandidateRequest,
  CandidateResponse,
  DeliveryReason,
} from "@repo/core";
import { CANDIDATE_WINDOW_MS } from "../algorithm/retention";
import {
  createTestDatabase,
  makeCandidate,
  makeCursors,
  makePost,
  noInvalidations,
} from "../algorithm/test-helpers";
import {
  mergeCandidates,
  readCursors,
  writeCursors,
} from "../algorithm/reservoir";
import {
  CANDIDATE_HEAD_NEED,
  createCandidateSync,
  deriveCandidateNeed,
} from "./candidate-sync";

const PROFILE_KEY = "guest:test-install";
const CUP_ID = "cup_daily";
const NOW = 1_785_916_800_000;

function response(
  overrides: Partial<CandidateResponse> = {},
): CandidateResponse {
  return {
    candidates: [],
    coveredSince: { channels: null, explore: null, following: null },
    cursor: { channels: null, explore: null, following: null, policy: null },
    exhausted: { channels: false, explore: false, following: false },
    generatedAt: NOW,
    invalidations: noInvalidations(),
    mode: "normal",
    ...overrides,
  };
}

async function seedInventory(
  db: Awaited<ReturnType<typeof createTestDatabase>>,
  count: number,
  reason: DeliveryReason,
): Promise<void> {
  await mergeCandidates(
    db,
    PROFILE_KEY,
    Array.from({ length: count }, () => makeCandidate(makePost(), [reason])),
    NOW,
  );
}

describe("candidate sync", () => {
  test("shares the total cap fairly when every raw lane is below low water", () => {
    expect(
      deriveCandidateNeed({ channels: 0, explore: 0, following: 0 }),
    ).toEqual({
      channels: 30,
      explore: 30,
      following: 30,
    });
    expect(
      deriveCandidateNeed({ channels: 40, explore: 40, following: 40 }),
    ).toEqual({
      channels: 0,
      explore: 0,
      following: 0,
    });
    expect(
      deriveCandidateNeed(
        { channels: 0, explore: 0, following: 0 },
        { channels: true, following: false },
      ),
    ).toEqual({ channels: 0, explore: 40, following: 40 });
  });

  test("requests raw per-lane deficits with only the privacy-safe request fields", async () => {
    const db = await createTestDatabase();
    await seedInventory(db, 10, {
      kind: "following",
      label: "@one@example.social",
    });
    await seedInventory(db, 10, {
      kind: "subscribed_source",
      sourceId: "tag:example.social:coffee",
    });
    await seedInventory(db, 10, { kind: "explore" });

    const requests: CandidateRequest[] = [];
    const sync = createCandidateSync({
      db,
      fetchCandidates: async (request) => {
        requests.push(request);
        return response();
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    const result = await sync.sync({ force: true });

    expect(result.status).toBe("success");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      cursor: { channels: null, explore: null, following: null, policy: null },
      need: { channels: 30, explore: 30, following: 30 },
    });
    expect(requests[0]?.exclude).toHaveLength(30);
    expect(Object.keys(requests[0] ?? {}).sort()).toEqual([
      "cursor",
      "exclude",
      "need",
    ]);
  });

  test("skips a normal sync above low water but force still makes one API call", async () => {
    const db = await createTestDatabase();
    await seedInventory(db, 40, {
      kind: "following",
      label: "@one@example.social",
    });
    await seedInventory(db, 40, {
      kind: "subscribed_source",
      sourceId: "tag:example.social:coffee",
    });
    await seedInventory(db, 40, { kind: "explore" });

    let calls = 0;
    const sync = createCandidateSync({
      db,
      fetchCandidates: async () => {
        calls += 1;
        return response();
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    await expect(sync.sync()).resolves.toMatchObject({
      status: "skipped",
      data: null,
    });
    await expect(sync.sync({ force: true })).resolves.toMatchObject({
      status: "success",
      data: response(),
    });
    expect(calls).toBe(1);
  });

  test("forwards stored cursors and never sends more than the exclude cap", async () => {
    const db = await createTestDatabase();
    await seedInventory(db, 250, { kind: "explore" });
    await writeCursors(
      db,
      PROFILE_KEY,
      makeCursors({
        cursor: {
          channels: "c1",
          explore: "e1",
          following: "f1",
          policy: "p1",
        },
      }),
      NOW,
    );

    let request: CandidateRequest | undefined;
    const sync = createCandidateSync({
      db,
      fetchCandidates: async (value) => {
        request = value;
        return response();
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    await sync.sync({ force: true });

    expect(request).toMatchObject({
      cursor: { channels: "c1", explore: "e1", following: "f1", policy: "p1" },
      need: { channels: 40, explore: 0, following: 40 },
    });
    expect(request?.exclude).toHaveLength(200);
  });

  test("does not refill a lane the server marked exhausted", async () => {
    const db = await createTestDatabase();
    await writeCursors(
      db,
      PROFILE_KEY,
      makeCursors({
        exhausted: { channels: true, explore: false, following: false },
      }),
      NOW,
    );

    let request: CandidateRequest | undefined;
    const sync = createCandidateSync({
      db,
      fetchCandidates: async (value) => {
        request = value;
        return response();
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    await sync.sync({ force: true });

    expect(request?.need).toEqual({ channels: 0, explore: 40, following: 40 });
  });

  test("single-flights concurrent callers and commits the response once", async () => {
    const db = await createTestDatabase();
    let release!: (value: CandidateResponse) => void;
    let started!: () => void;
    const responseStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const responseGate = new Promise<CandidateResponse>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const post = makePost();
    const sync = createCandidateSync({
      db,
      fetchCandidates: async () => {
        calls += 1;
        started();
        return responseGate;
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    const first = sync.sync({ force: true });
    const second = sync.sync({ force: true });
    await responseStarted;
    expect(first).toBe(second);

    release(response({ candidates: [makeCandidate(post)] }));
    await expect(first).resolves.toMatchObject({ status: "success" });
    expect(calls).toBe(1);
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        [PROFILE_KEY],
      ),
    ).toEqual({ count: 1 });
  });

  test("commits reset, candidates and cursors, while returning mode and reset data", async () => {
    const db = await createTestDatabase();
    const stale = makePost();
    const fresh = makePost();
    await mergeCandidates(db, PROFILE_KEY, [makeCandidate(stale)], NOW);

    const sync = createCandidateSync({
      db,
      fetchCandidates: async () =>
        response({
          candidates: [makeCandidate(fresh)],
          cursor: {
            channels: null,
            explore: null,
            following: null,
            policy: "p2",
          },
          invalidations: { authorIds: [], postIds: [], resetReservoir: true },
          mode: "night_snack",
        }),
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    const result = await sync.sync({ force: true });

    expect(result).toMatchObject({
      status: "success",
      data: {
        invalidations: { resetReservoir: true },
        mode: "night_snack",
      },
    });
    expect(
      await db.getAllAsync<{ post_id: string }>(
        "SELECT post_id FROM candidates WHERE profile_key = ?",
        [PROFILE_KEY],
      ),
    ).toEqual([{ post_id: fresh.id }]);
    expect((await readCursors(db, PROFILE_KEY)).policy.cursor).toBe("p2");
  });

  test("does not commit a response from an invalidated generation", async () => {
    const db = await createTestDatabase();
    let release!: (value: CandidateResponse) => void;
    let started!: () => void;
    const responseStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const responseGate = new Promise<CandidateResponse>((resolve) => {
      release = resolve;
    });
    const post = makePost();
    const sync = createCandidateSync({
      db,
      fetchCandidates: async () => {
        started();
        return responseGate;
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    const pending = sync.sync({ force: true });
    await responseStarted;
    sync.invalidate();
    release(response({ candidates: [makeCandidate(post)] }));

    await expect(pending).resolves.toMatchObject({
      status: "stale",
      data: null,
    });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        [PROFILE_KEY],
      ),
    ).toEqual({ count: 0 });
  });

  test("does not commit a response after the profile key changes", async () => {
    const db = await createTestDatabase();
    let release!: (value: CandidateResponse) => void;
    let started!: () => void;
    const responseStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const responseGate = new Promise<CandidateResponse>((resolve) => {
      release = resolve;
    });
    const post = makePost();
    const sync = createCandidateSync({
      db,
      fetchCandidates: async () => {
        started();
        return responseGate;
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    const pending = sync.sync({ force: true });
    await responseStarted;
    sync.setProfileKey("account:new-user");
    release(response({ candidates: [makeCandidate(post)] }));

    await expect(pending).resolves.toMatchObject({
      status: "stale",
      data: null,
    });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        [PROFILE_KEY],
      ),
    ).toEqual({ count: 0 });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        ["account:new-user"],
      ),
    ).toEqual({ count: 0 });
  });

  test("returns offline without inventing candidates when the API fails", async () => {
    const db = await createTestDatabase();
    const offline = Object.assign(new Error("offline"), { code: "offline" });
    const sync = createCandidateSync({
      db,
      fetchCandidates: async () => {
        throw offline;
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    await expect(sync.sync({ force: true })).resolves.toMatchObject({
      status: "offline",
      data: null,
    });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        [PROFILE_KEY],
      ),
    ).toEqual({ count: 0 });
  });

  test("returns an API error without committing a response", async () => {
    const db = await createTestDatabase();
    const failure = new Error("bad gateway");
    const sync = createCandidateSync({
      db,
      fetchCandidates: async () => {
        throw failure;
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    await expect(sync.sync({ force: true })).resolves.toMatchObject({
      status: "error",
      data: null,
    });
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM candidates WHERE profile_key = ?",
        [PROFILE_KEY],
      ),
    ).toEqual({ count: 0 });
  });

  test("a head sync asks every lane from the top, exhausted or full, and keeps the tail", async () => {
    const db = await createTestDatabase();
    await seedInventory(db, 40, { kind: "explore" });
    await writeCursors(
      db,
      PROFILE_KEY,
      makeCursors({
        cursor: { channels: null, explore: "e-tail", following: "f-tail", policy: "p1" },
        exhausted: { channels: false, explore: false, following: true },
      }),
      NOW,
    );

    let request: CandidateRequest | undefined;
    const sync = createCandidateSync({
      db,
      fetchCandidates: async (value) => {
        request = value;
        return response({
          cursor: { channels: "c-head", explore: "e-head", following: "f-head", policy: "p2" },
        });
      },
      now: () => NOW,
      profileKey: PROFILE_KEY,
      cupId: () => CUP_ID,
      windowMs: CANDIDATE_WINDOW_MS,
    });

    await sync.sync({ direction: "head" });

    // Lane cursors are dropped so the server starts at the newest post; the
    // policy cursor is not a lane and keeps its place.
    expect(request?.cursor).toEqual({
      channels: null,
      explore: null,
      following: null,
      policy: "p1",
    });
    // Explore is "full" and Following "exhausted"; both are still asked (the
    // 90-post total then scales every lane proportionally).
    expect(request?.need.explore).toBeGreaterThan(0);
    expect(request?.need.explore).toBeLessThanOrEqual(CANDIDATE_HEAD_NEED);
    expect(request?.need.following).toBeGreaterThan(0);

    const stored = await readCursors(db, PROFILE_KEY);
    // A live tail survives a head page; an exhausted or missing one takes the head's.
    expect(stored.explore.cursor).toBe("e-tail");
    expect(stored.following.cursor).toBe("f-head");
    expect(stored.channels.cursor).toBe("c-head");
    expect(stored.policy.cursor).toBe("p2");
  });
});
