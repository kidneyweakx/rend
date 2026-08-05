// The schema's own promises: it can be applied twice, every table is
// profile-partitioned, and the indexes the reservoir queries by exist.

import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ALGORITHM_TABLES, applySchema } from './schema';
import { adaptBunSqlite, createTestDatabase } from './test-helpers';

interface NameRow {
  name: string;
}

describe('applySchema', () => {
  test('is idempotent', async () => {
    const db = adaptBunSqlite(new Database(':memory:'));
    await applySchema(db);
    await applySchema(db);

    const tables = await db.getAllAsync<NameRow>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
    );
    expect(tables.map((row) => row.name).sort()).toEqual([...ALGORITHM_TABLES].sort());
  });

  test('every table carries profile_key as the first column of its primary key', async () => {
    const db = await createTestDatabase();

    for (const table of ALGORITHM_TABLES) {
      const columns = await db.getAllAsync<{ name: string; pk: number }>(
        `PRAGMA table_info(${table})`
      );
      const primaryKey = columns
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name);

      expect(primaryKey.length).toBeGreaterThan(0);
      // Not just "has the column" — first in the key, so an isolated read is
      // also the indexed read and a query that forgot it degrades visibly.
      expect(primaryKey[0]).toBe('profile_key');
    }
  });

  test('indexes the reservoir actually queries by exist, profile-first', async () => {
    const db = await createTestDatabase();
    const indexes = await db.getAllAsync<NameRow>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'"
    );
    const names = indexes.map((row) => row.name);

    expect(names).toContain('candidates_received');
    expect(names).toContain('candidates_created');
    expect(names).toContain('candidates_author');
    expect(names).toContain('cup_history_at');
    expect(names).toContain('post_embeddings_lru');
    expect(names).toContain('inbox_items_created');

    for (const name of names) {
      const columns = await db.getAllAsync<{ name: string; seqno: number }>(
        `PRAGMA index_info(${name})`
      );
      const first = columns.find((column) => column.seqno === 0);
      expect(first?.name).toBe('profile_key');
    }
  });

  test('cup_history refuses a state that is neither shown nor dismissed', async () => {
    const db = await createTestDatabase();
    await expect(
      db.runAsync(
        "INSERT INTO cup_history (profile_key, cup_id, post_id, state, at) VALUES ('p','c','x','skimmed',0)"
      )
    ).rejects.toThrow();
  });

  test('lane_cursors refuses a lane that does not exist', async () => {
    const db = await createTestDatabase();
    await expect(
      db.runAsync(
        "INSERT INTO lane_cursors (profile_key, lane, updated_at) VALUES ('p','trending',0)"
      )
    ).rejects.toThrow();
  });
});
