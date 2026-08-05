// A D1 binding backed by real SQLite.
//
// Not a stand-in the way `fake-bucket.ts` is. Faking R2 is reasonable — its
// contract is a handful of key operations. Faking a query planner is not: the
// whole reason the index moved to D1 is to let SQL do the filtering, ordering
// and counting, so a fake that reimplements those in TypeScript would be
// testing the fake. `bun:sqlite` is the same engine D1 runs, so a query that
// passes here is a query that parses, plans and returns the same rows there.
//
// The schema comes from the migration file rather than a copy, so a column
// added to one and not the other fails the suite instead of drifting.

import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeBucket } from './fake-bucket';
import type { Store } from '../src/storage/store';

const MIGRATIONS_DIR = join(import.meta.dir, '..', 'migrations');

/**
 * `--` comments can hold apostrophes and the odd semicolon, so they are stripped
 * before the split rather than after. Nothing here has to survive a string
 * literal containing `;` because no migration has one.
 */
function statementsOf(sql: string): string[] {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function applyMigrations(db: Database): void {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    for (const statement of statementsOf(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))) {
      db.run(statement);
    }
  }
}

function resultOf<T>(results: T[], changes = 0): D1Result<T> {
  return {
    results,
    success: true,
    meta: {
      changes,
      duration: 0,
      last_row_id: 0,
      rows_read: results.length,
      rows_written: changes,
    },
  } as unknown as D1Result<T>;
}

/** Counts rows returned to the Worker. See {@link CountingD1.rowsReturned}. */
type RowMeter = (rows: number) => void;

function statementFor(
  db: Database,
  query: string,
  bound: unknown[],
  meter: RowMeter
): D1PreparedStatement {
  const statement = {
    bind: (...values: unknown[]) => statementFor(db, query, values, meter),

    async first<T>(column?: string) {
      const row = db.query(query).get(...(bound as never[])) as Record<string, unknown> | null;
      meter(row ? 1 : 0);
      if (!row) return null;
      return (column ? row[column] : row) as T;
    },

    async all<T>() {
      const rows = db.query(query).all(...(bound as never[])) as T[];
      meter(rows.length);
      return resultOf(rows);
    },

    async run<T>() {
      // `RETURNING` makes an INSERT/UPDATE produce rows, and `.run()` in
      // bun:sqlite discards them — so go through `.all()` and read the change
      // count off the connection, which is what D1's `meta.changes` reports.
      const rows = db.query(query).all(...(bound as never[])) as T[];
      const changes = (db.query('SELECT changes() AS n').get() as { n: number }).n;
      meter(rows.length);
      return resultOf(rows, changes);
    },

    async raw<T>() {
      const rows = db.query(query).values(...(bound as never[]));
      meter(rows.length);
      return rows as T[];
    },
  };

  return statement as unknown as D1PreparedStatement;
}

export interface CountingD1 extends D1Database {
  /**
   * Rows this fake handed back to the Worker.
   *
   * This is deliberately not called "rows read": Cloudflare bills rows the
   * planner visits, while `bun:sqlite` exposes only result rows here. A query
   * can return one row after visiting ten thousand. Candidate scan budgets are
   * therefore tested through cursor progress, hard-window fixtures, and
   * EXPLAIN plan structure; this meter only catches output over-fetch.
   */
  rowsReturned(): number;
  /** Zero the meter, so one call can be measured on its own. */
  resetReturnedRowCount(): void;
}

export function createFakeD1(): CountingD1 {
  const db = new Database(':memory:');
  db.run('PRAGMA foreign_keys = ON');
  applyMigrations(db);
  let batchQueue: Promise<void> = Promise.resolve();
  let rows = 0;
  const meter: RowMeter = (count) => {
    rows += count;
  };

  const database = {
    rowsReturned: () => rows,
    resetReturnedRowCount: () => {
      rows = 0;
    },

    prepare: (query: string) => statementFor(db, query, [], meter),

    async batch<T>(statements: D1PreparedStatement[]) {
      // D1 serializes batches against a database. The fake shares one SQLite
      // connection, so concurrent writes must queue or their transactions
      // would overlap even though production D1 accepts the same workload.
      const result = batchQueue.then(async () => {
        // D1 runs a batch in one transaction. Tests that assert a half-applied
        // batch cannot happen depend on this being a real one.
        db.run('BEGIN');
        try {
          const out: D1Result<T>[] = [];
          for (const statement of statements) out.push((await statement.run()) as D1Result<T>);
          db.run('COMMIT');
          return out;
        } catch (error) {
          db.run('ROLLBACK');
          throw error;
        }
      });
      batchQueue = result.then(
        () => undefined,
        () => undefined
      );
      return result;
    },

    async exec(query: string) {
      let count = 0;
      for (const statement of statementsOf(query)) {
        db.run(statement);
        count += 1;
      }
      return { count, duration: 0 };
    },

    async dump() {
      return new ArrayBuffer(0);
    },
  };

  return database as unknown as CountingD1;
}

/**
 * The pair every storage function takes. See `src/storage/store.ts`.
 *
 * The bucket keeps its concrete fake type rather than widening to `R2Bucket`,
 * so tests that assert on `bucket.size()` — how many objects a delete actually
 * removed — still can.
 */
export function createFakeStore(): Store & {
  db: CountingD1;
  bucket: ReturnType<typeof createFakeBucket>;
} {
  return { db: createFakeD1(), bucket: createFakeBucket() };
}
