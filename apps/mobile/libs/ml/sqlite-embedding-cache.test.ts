import { describe, expect, test } from "bun:test";
import { createTestDatabase } from "../algorithm/test-helpers";
import { SqliteEmbeddingCache } from "./sqlite-embedding-cache";

const MODEL = "model-v1";

describe("SqliteEmbeddingCache", () => {
  test("stores and reads rule vectors by profile, model, id and target", async () => {
    const db = await createTestDatabase();
    const cache = new SqliteEmbeddingCache({
      database: () => Promise.resolve(db),
      profileKey: "account:a",
    });
    const vector = new Float32Array([0.25, 0.75]);

    await cache.putRule("topping-1", "咖啡", MODEL, vector);

    expect(
      Array.from(await cache.getRule("topping-1", "咖啡", MODEL) ?? []),
    ).toEqual(Array.from(vector));
    expect(await cache.getRule("topping-1", "茶", MODEL)).toBeNull();
  });

  test("model cleanup removes post and rule vectors only in this profile", async () => {
    const db = await createTestDatabase();
    const cache = new SqliteEmbeddingCache({
      database: () => Promise.resolve(db),
      profileKey: "account:a",
    });
    await cache.put("post-1", "old", new Float32Array([1, 0]));
    await cache.putRule("rule-1", "咖啡", "old", new Float32Array([0, 1]));
    await db.runAsync(
      `INSERT INTO post_embeddings
         (profile_key, post_id, model_version, dimension, embedding, computed_at)
       VALUES ('account:b', 'post-b', 'old', 2, ?, 1)`,
      [new Uint8Array([0, 0, 128, 63, 0, 0, 0, 0])],
    );

    await cache.clearModelVersion("old");

    expect(await cache.get("post-1", "old")).toBeNull();
    expect(await cache.getRule("rule-1", "咖啡", "old")).toBeNull();
    expect(
      await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM post_embeddings WHERE profile_key = 'account:b'",
      ),
    ).toEqual({ count: 1 });
  });
});
