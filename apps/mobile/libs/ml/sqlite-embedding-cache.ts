import type { AlgorithmDatabase } from "../algorithm/types";
import { embeddingFromBytes, embeddingToBytes } from "./embedding-bytes";
import type { EmbeddingCache, RuleEmbeddingCache } from "./types";

interface EmbeddingRow {
  dimension: number;
  embedding: Uint8Array;
}

/**
 * `post_embeddings` in `xrend.algorithm.db` (§13.1).
 *
 * Two changes from the Phase 0 prototype, and neither is cosmetic:
 *
 * 1. **It no longer owns a database.** The table moved out of
 *    `embedding-prototype.db` and onto the shared algorithm database, where the
 *    candidates it describes live — so a `resetReservoir` can clear the posts
 *    and their vectors in one transaction rather than leaving one half of the
 *    pair behind. The database arrives through `AlgorithmDatabase`, which is
 *    also why this class can be tested against real SQL.
 * 2. **Rows are partitioned by `profileKey`.** The model artifact is shared
 *    across profiles; its output about a particular profile's candidates is
 *    not (§6.1).
 *
 * `database` is a thunk so constructing this opens nothing — the adapter is
 * built during app start and must do no I/O until `initialize()`.
 */
export class SqliteEmbeddingCache implements EmbeddingCache, RuleEmbeddingCache {
  readonly #database: () => Promise<AlgorithmDatabase>;
  readonly #profileKey: string;

  constructor(options: {
    database: () => Promise<AlgorithmDatabase>;
    profileKey: string;
  }) {
    this.#database = options.database;
    this.#profileKey = options.profileKey;
  }

  async get(
    postId: string,
    modelVersion: string,
  ): Promise<Float32Array | null> {
    const database = await this.#database();
    const row = await database.getFirstAsync<EmbeddingRow>(
      `SELECT dimension, embedding
       FROM post_embeddings
       WHERE profile_key = ? AND post_id = ? AND model_version = ?`,
      [this.#profileKey, postId, modelVersion],
    );
    if (!row) return null;
    try {
      const embedding = embeddingFromBytes(row.embedding);
      if (embedding.length !== row.dimension)
        throw new Error("Stored embedding dimension mismatch");
      return embedding;
    } catch {
      await database.runAsync(
        `DELETE FROM post_embeddings
         WHERE profile_key = ? AND post_id = ? AND model_version = ?`,
        [this.#profileKey, postId, modelVersion],
      );
      return null;
    }
  }

  async put(
    postId: string,
    modelVersion: string,
    embedding: Float32Array,
  ): Promise<Float32Array> {
    const database = await this.#database();
    await database.runAsync(
      `INSERT OR IGNORE INTO post_embeddings
         (profile_key, post_id, model_version, dimension, embedding, computed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        this.#profileKey,
        postId,
        modelVersion,
        embedding.length,
        embeddingToBytes(embedding),
        Date.now(),
      ],
    );
    const stored = await this.get(postId, modelVersion);
    if (!stored)
      throw new Error("Embedding cache write did not produce a readable row");
    return stored;
  }

  async getRule(
    ruleId: string,
    text: string,
    modelVersion: string,
  ): Promise<Float32Array | null> {
    const database = await this.#database();
    const row = await database.getFirstAsync<EmbeddingRow>(
      `SELECT dimension, embedding
       FROM rule_embeddings
       WHERE profile_key = ? AND rule_id = ? AND target = ? AND model_version = ?`,
      [this.#profileKey, ruleId, text, modelVersion],
    );
    if (!row) return null;
    try {
      const embedding = embeddingFromBytes(row.embedding);
      if (embedding.length !== row.dimension)
        throw new Error("Stored rule embedding dimension mismatch");
      return embedding;
    } catch {
      await database.runAsync(
        `DELETE FROM rule_embeddings
         WHERE profile_key = ? AND rule_id = ? AND target = ? AND model_version = ?`,
        [this.#profileKey, ruleId, text, modelVersion],
      );
      return null;
    }
  }

  async putRule(
    ruleId: string,
    text: string,
    modelVersion: string,
    embedding: Float32Array,
  ): Promise<Float32Array> {
    const database = await this.#database();
    await database.runAsync(
      `INSERT OR IGNORE INTO rule_embeddings
         (profile_key, rule_id, target, model_version, dimension, embedding, computed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        this.#profileKey,
        ruleId,
        text,
        modelVersion,
        embedding.length,
        embeddingToBytes(embedding),
        Date.now(),
      ],
    );
    const stored = await this.getRule(ruleId, text, modelVersion);
    if (!stored)
      throw new Error("Rule embedding cache write did not produce a readable row");
    return stored;
  }

  /**
   * Scoped to this profile, like everything else here.
   *
   * Another profile's vectors for the same retired model are dead weight rather
   * than a hazard — they are keyed by `model_version`, so nothing will ever read
   * one back — and they go when that profile next sweeps. Widening this to every
   * profile would be the one write in this class that crosses the §6.1 boundary.
   */
  async clearModelVersion(modelVersion: string): Promise<void> {
    const database = await this.#database();
    await database.runAsync(
      "DELETE FROM post_embeddings WHERE profile_key = ? AND model_version = ?",
      [this.#profileKey, modelVersion],
    );
    await database.runAsync(
      "DELETE FROM rule_embeddings WHERE profile_key = ? AND model_version = ?",
      [this.#profileKey, modelVersion],
    );
  }
}
