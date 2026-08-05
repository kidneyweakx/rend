// §13.2's bounds, each asserted against the constant the sweep uses rather than
// a number restated here — a retention test that hard-codes 2000 passes when
// somebody changes the constant and forgets the sweep.

import { describe, expect, test } from 'bun:test';
import { markShown, mergeCandidates } from './reservoir';
import {
  CANDIDATE_MAX_AGE_MS,
  CANDIDATE_MAX_ROWS,
  CANDIDATE_WINDOW_MS,
  EMBEDDING_MAX_ROWS,
  HISTORY_MAX_AGE_MS,
  INBOX_MAX_AGE_MS,
  INBOX_MAX_ITEMS,
  sweep,
  wipeEmbeddingsForModelChange,
} from './retention';
import { createTestDatabase, makeCandidate, makePost } from './test-helpers';
import type { AlgorithmDatabase } from './types';

const A = 'account:u_a';
const B = 'account:u_b';
const NOW = 1_785_916_800_000;
const VECTOR = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

async function count(db: AlgorithmDatabase, table: string, profileKey: string): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ${table} WHERE profile_key = ?`,
    [profileKey]
  );
  return row?.count ?? 0;
}

async function insertEmbedding(
  db: AlgorithmDatabase,
  profileKey: string,
  postId: string,
  modelVersion: string,
  computedAt: number
): Promise<void> {
  await db.runAsync(
    `INSERT INTO post_embeddings
       (profile_key, post_id, model_version, dimension, embedding, computed_at)
     VALUES (?, ?, ?, 2, ?, ?)`,
    [profileKey, postId, modelVersion, VECTOR, computedAt]
  );
}

async function insertInboxItem(
  db: AlgorithmDatabase,
  profileKey: string,
  postId: string,
  createdAt: number
): Promise<void> {
  await db.runAsync(
    `INSERT INTO inbox_items (profile_key, post_id, cup_ids, primary_cup_id, created_at)
     VALUES (?, ?, '["cup"]', 'cup', ?)`,
    [profileKey, postId, createdAt]
  );
}

describe('the candidate reservoir', () => {
  test('48 hours of arrival is the primary control', async () => {
    const db = await createTestDatabase();
    await mergeCandidates(db, A, [makeCandidate(makePost())], NOW - CANDIDATE_WINDOW_MS + 1);
    await mergeCandidates(db, A, [makeCandidate(makePost())], NOW - CANDIDATE_WINDOW_MS - 1);

    const result = await sweep(db, A, NOW);

    expect(result.candidatesRemoved).toBe(1);
    expect(await count(db, 'candidates', A)).toBe(1);
  });

  test('seven days of post age is an outer bound on a different clock', async () => {
    const db = await createTestDatabase();
    // Arrived a minute ago — inside the window — but written last month. This
    // is the case the arrival window structurally cannot see: a federated
    // backfill. Fresh by arrival, stale by every measure a reader has.
    const ancient = makePost({ createdAt: NOW - CANDIDATE_MAX_AGE_MS - 1 });
    const recent = makePost({ createdAt: NOW - 1000 });
    await mergeCandidates(db, A, [makeCandidate(ancient), makeCandidate(recent)], NOW - 60_000);

    await sweep(db, A, NOW);

    const rows = await db.getAllAsync<{ post_id: string }>(
      'SELECT post_id FROM candidates WHERE profile_key = ?',
      [A]
    );
    expect(rows.map((row) => row.post_id)).toEqual([recent.id]);
  });

  test('2000 rows is exact, newest by arrival survive', async () => {
    const db = await createTestDatabase();
    const overflow = 5;
    for (let index = 0; index < CANDIDATE_MAX_ROWS + overflow; index += 1) {
      await db.runAsync(
        `INSERT INTO candidates (profile_key, post_id, author_id, body, created_at, received_at)
         VALUES (?, ?, 'u_x', '{}', ?, ?)`,
        [A, `p_${index}`, NOW, NOW - (CANDIDATE_MAX_ROWS + overflow - index)]
      );
    }

    const result = await sweep(db, A, NOW);

    expect(result.candidatesRemoved).toBe(overflow);
    expect(await count(db, 'candidates', A)).toBe(CANDIDATE_MAX_ROWS);
    const oldest = await db.getFirstAsync<{ post_id: string }>(
      'SELECT post_id FROM candidates WHERE profile_key = ? ORDER BY received_at ASC LIMIT 1',
      [A]
    );
    expect(oldest?.post_id).toBe(`p_${overflow}`);
  });

  test('delivery reasons go with the candidate; history, embeddings and inbox do not', async () => {
    const db = await createTestDatabase();
    const post = makePost();
    await mergeCandidates(db, A, [makeCandidate(post)], NOW - CANDIDATE_WINDOW_MS - 1);
    await markShown(db, A, 'cup', [post.id], NOW);
    await insertEmbedding(db, A, post.id, 'v1', NOW);
    await insertInboxItem(db, A, post.id, NOW);

    await sweep(db, A, NOW);

    expect(await count(db, 'candidate_reasons', A)).toBe(0);
    // §8.5: history outliving the candidate is the point — a post that ages out
    // and is re-supplied must not come back as if it had never been seen.
    expect(await count(db, 'cup_history', A)).toBe(1);
    // Bounded by their own LRU / 30-day rules, not by the reservoir.
    expect(await count(db, 'post_embeddings', A)).toBe(1);
    expect(await count(db, 'inbox_items', A)).toBe(1);
  });

  test('sweeps one profile only', async () => {
    const db = await createTestDatabase();
    await mergeCandidates(db, A, [makeCandidate(makePost())], NOW - CANDIDATE_WINDOW_MS - 1);
    await mergeCandidates(db, B, [makeCandidate(makePost())], NOW - CANDIDATE_WINDOW_MS - 1);

    await sweep(db, A, NOW);

    expect(await count(db, 'candidates', A)).toBe(0);
    expect(await count(db, 'candidates', B)).toBe(1);
  });
});

describe('shown/dismissed history', () => {
  test('expires after seven days', async () => {
    const db = await createTestDatabase();
    await markShown(db, A, 'cup', ['p_old'], NOW - HISTORY_MAX_AGE_MS - 1);
    await markShown(db, A, 'cup', ['p_new'], NOW - HISTORY_MAX_AGE_MS + 1);

    const result = await sweep(db, A, NOW);

    expect(result.historyRemoved).toBe(1);
    const rows = await db.getAllAsync<{ post_id: string }>(
      'SELECT post_id FROM cup_history WHERE profile_key = ?',
      [A]
    );
    expect(rows.map((row) => row.post_id)).toEqual(['p_new']);
  });
});

describe('embeddings', () => {
  test('a 1000-row LRU keeps the most recently computed', async () => {
    const db = await createTestDatabase();
    const overflow = 3;
    for (let index = 0; index < EMBEDDING_MAX_ROWS + overflow; index += 1) {
      await insertEmbedding(db, A, `p_${index}`, 'v1', NOW - (EMBEDDING_MAX_ROWS - index));
    }

    const result = await sweep(db, A, NOW);

    expect(result.embeddingsRemoved).toBe(overflow);
    expect(await count(db, 'post_embeddings', A)).toBe(EMBEDDING_MAX_ROWS);
    const oldest = await db.getFirstAsync<{ post_id: string }>(
      'SELECT post_id FROM post_embeddings WHERE profile_key = ? ORDER BY computed_at ASC LIMIT 1',
      [A]
    );
    expect(oldest?.post_id).toBe(`p_${overflow}`);
  });

  test('a model version change wipes every vector from the old space', async () => {
    const db = await createTestDatabase();
    await insertEmbedding(db, A, 'p_1', 'bge-small-zh-v1.5', NOW);
    await insertEmbedding(db, A, 'p_2', 'bge-small-zh-v1.5', NOW);
    await insertEmbedding(db, A, 'p_3', 'bge-small-zh-v2', NOW);

    const result = await sweep(db, A, NOW, { modelVersion: 'bge-small-zh-v2' });

    expect(result.embeddingsRemoved).toBe(2);
    const rows = await db.getAllAsync<{ model_version: string }>(
      'SELECT model_version FROM post_embeddings WHERE profile_key = ?',
      [A]
    );
    expect(rows.map((row) => row.model_version)).toEqual(['bge-small-zh-v2']);
  });

  test('no model version named means no version is retired', async () => {
    const db = await createTestDatabase();
    await insertEmbedding(db, A, 'p_1', 'v1', NOW);
    await insertEmbedding(db, A, 'p_2', 'v2', NOW);

    await sweep(db, A, NOW);

    expect(await count(db, 'post_embeddings', A)).toBe(2);
  });

  test('a model change does not reach another profile', async () => {
    const db = await createTestDatabase();
    await insertEmbedding(db, B, 'p_1', 'v1', NOW);
    expect(await wipeEmbeddingsForModelChange(db, A, 'v2')).toBe(0);
    expect(await count(db, 'post_embeddings', B)).toBe(1);
  });
});

describe('the info inbox', () => {
  test('30 days, and 100 items, whichever hits first', async () => {
    const db = await createTestDatabase();
    await insertInboxItem(db, A, 'p_stale', NOW - INBOX_MAX_AGE_MS - 1);
    const overflow = 4;
    for (let index = 0; index < INBOX_MAX_ITEMS + overflow; index += 1) {
      await insertInboxItem(db, A, `p_${index}`, NOW - (INBOX_MAX_ITEMS - index));
    }

    const result = await sweep(db, A, NOW);

    expect(result.inboxRemoved).toBe(1 + overflow);
    expect(await count(db, 'inbox_items', A)).toBe(INBOX_MAX_ITEMS);
  });
});
