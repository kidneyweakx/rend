// The one place `expo-sqlite` is imported.
//
// Everything else in `libs/algorithm/` takes `AlgorithmDatabase`, which is why
// the reservoir and the retention sweep can be run against real SQL under `bun
// test` — see `test-helpers.ts`.

import { openDatabaseAsync } from 'expo-sqlite';
import { applySchema } from './schema';
import type { AlgorithmDatabase, SqlBindValue } from './types';

/**
 * §13.1 names this file. It is not the Phase 0 `embedding-prototype.db`, which
 * is abandoned rather than migrated — see `schema.ts`.
 */
export const ALGORITHM_DATABASE_NAME = 'xrend.algorithm.db';

let handle: Promise<AlgorithmDatabase> | null = null;

/**
 * Open the database and apply the schema, once per process.
 *
 * The promise is memoised rather than the resolved value, so two callers racing
 * at startup share one open and one `applySchema` instead of two.
 *
 * Nothing on the first-paint path may await this (rule 10): the cup's MMKV
 * viewport is what renders frame 1, and the reservoir is read after.
 */
export function openAlgorithmDatabase(): Promise<AlgorithmDatabase> {
  handle ??= open();
  return handle;
}

async function open(): Promise<AlgorithmDatabase> {
  const database = await openDatabaseAsync(ALGORITHM_DATABASE_NAME);

  const adapted: AlgorithmDatabase = {
    execAsync(source: string) {
      return database.execAsync(source);
    },
    async runAsync(source: string, params: readonly SqlBindValue[] = []) {
      const result = await database.runAsync(source, [...params]);
      return { changes: result.changes, lastInsertRowId: result.lastInsertRowId };
    },
    getFirstAsync<TRow>(source: string, params: readonly SqlBindValue[] = []) {
      return database.getFirstAsync<TRow>(source, [...params]);
    },
    getAllAsync<TRow>(source: string, params: readonly SqlBindValue[] = []) {
      return database.getAllAsync<TRow>(source, [...params]);
    },
    withTransactionAsync(task: () => Promise<void>) {
      return database.withTransactionAsync(task);
    },
  };

  await applySchema(adapted);
  return adapted;
}
