// `bun:sqlite` behind `AlgorithmDatabase`, plus fixtures.
//
// This is what makes the reservoir tests run real SQL: the same statements, the
// same constraints, the same transaction semantics that `expo-sqlite` will run
// on a phone — against a database that exists for the length of one test.
//
// Mirrors `libs/ml/test-helpers.ts`. Not a test file itself; nothing here runs
// in production.

import { Database } from 'bun:sqlite';
import type { Candidate, DeliveryReason, Post } from '@repo/core';
import { applySchema } from './schema';
import type { AlgorithmDatabase, CursorAdvance, SqlBindValue } from './types';

/** An in-memory database with the schema already applied. */
export async function createTestDatabase(): Promise<AlgorithmDatabase> {
  const db = adaptBunSqlite(new Database(':memory:'));
  await applySchema(db);
  return db;
}

export function adaptBunSqlite(database: Database): AlgorithmDatabase {
  return {
    async execAsync(source: string) {
      database.exec(source);
    },
    async runAsync(source: string, params: readonly SqlBindValue[] = []) {
      const result = database.run(source, params as SqlBindValue[]);
      return { changes: result.changes, lastInsertRowId: Number(result.lastInsertRowid) };
    },
    async getFirstAsync<TRow>(source: string, params: readonly SqlBindValue[] = []) {
      return (database.query(source).get(...(params as SqlBindValue[])) as TRow | null) ?? null;
    },
    async getAllAsync<TRow>(source: string, params: readonly SqlBindValue[] = []) {
      return database.query(source).all(...(params as SqlBindValue[])) as TRow[];
    },
    /**
     * Manual BEGIN/COMMIT rather than `Database.transaction()`, which only
     * wraps synchronous work — the reservoir's unit of atomicity is a sequence
     * of awaits, so a synchronous wrapper would commit before the first one
     * resolved and quietly stop testing the thing under test.
     */
    async withTransactionAsync(task: () => Promise<void>) {
      database.run('BEGIN');
      try {
        await task();
        database.run('COMMIT');
      } catch (error) {
        database.run('ROLLBACK');
        throw error;
      }
    },
  };
}

let sequence = 0;

/** A wire `Post` with every required field, so `PostSchema` accepts it back out. */
export function makePost(overrides: Partial<Post> = {}): Post {
  sequence += 1;
  return {
    author: { handle: `水豚${sequence}`, id: `u_${sequence}` },
    category: 'food_treaty',
    createdAt: 1_785_916_800_000,
    heat: { level: 'calm', score: 0.08, signals: [] },
    hidden: false,
    id: `p_${sequence}`,
    images: [],
    originalText: null,
    raw: false,
    reactions: { drift: 0, melt: 0, sip: 0 },
    remote: null,
    softenedBy: 'none',
    text: '今天的早餐是蛋餅',
    topics: [],
    viewerReaction: null,
    ...overrides,
  };
}

export function makeCandidate(
  post: Post,
  deliveryReasons: DeliveryReason[] = [{ kind: 'explore' }]
): Candidate {
  return { deliveryReasons, post };
}

/** A `CursorAdvance` with every lane filled in, so tests only state what differs. */
export function makeCursors(overrides: Partial<CursorAdvance> = {}): CursorAdvance {
  return {
    coveredSince: { channels: null, explore: null, following: null },
    cursor: { channels: null, explore: null, following: null, policy: null },
    exhausted: { channels: false, explore: false, following: false },
    ...overrides,
  };
}

export function noInvalidations(): {
  authorIds: string[];
  postIds: string[];
  resetReservoir: boolean;
} {
  return { authorIds: [], postIds: [], resetReservoir: false };
}

/** One row in each device-fetch table, so "every table" tests cover them too. */
export async function seedDeviceFetchRows(
  db: AlgorithmDatabase,
  profileKey: string,
  postId = 'dev:seed'
): Promise<void> {
  await db.runAsync(
    `INSERT INTO device_source_state (profile_key, source_id, last_run_at, next_run_at)
     VALUES (?, 'tag:klog.example:%E8%B2%93', 1, 1)`,
    [profileKey]
  );
  await db.runAsync(
    `INSERT INTO device_imports
       (profile_key, source_id, object_id, url, post_id, created_at, imported_at)
     VALUES (?, 'tag:klog.example:%E8%B2%93', 'https://klog.example/1', 'https://klog.example/@a/1', ?, 1, 1)`,
    [profileKey, postId]
  );
}
