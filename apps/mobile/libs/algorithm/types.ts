// The on-device candidate reservoir, as interfaces.
//
// `expo-sqlite` is a native module: it cannot be loaded by `bun test`, and a
// layer that imports it directly can only ever be tested against a mock of
// itself. So this file declares the *smallest* database surface the reservoir
// actually uses, `database.ts` adapts `expo-sqlite` to it, and the tests adapt
// `bun:sqlite` to it — which means the tests exercise real SQL, real
// transactions and real constraint violations rather than a hand-written stub
// that agrees with whatever the code happens to do.
//
// Same pattern, same reason, as `libs/ml/types.ts` (`EmbeddingCache`,
// `ArtifactProvider`, `EmbeddingModelRuntime`).

import type {
  Candidate,
  CandidateCoverage,
  CandidateCursor,
  CandidateExhaustion,
  CandidateInvalidations,
  CandidateLane,
  DeliveryReason,
  Post,
} from '@repo/core';

/**
 * What may be bound to a statement.
 *
 * Deliberately **without** `boolean`, even though `expo-sqlite` accepts one:
 * SQLite has no boolean type, and letting one through means the storage layer
 * sometimes writes `1` and sometimes writes whatever a driver decided a
 * `boolean` should be. Every flag in this schema is an explicit `0` / `1`.
 */
export type SqlBindValue = string | number | null | Uint8Array;

export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

/**
 * The database, reduced to the five methods this layer calls.
 *
 * Parameters are an array rather than `expo-sqlite`'s variadic form so that a
 * statement built from a chunked `IN (...)` list is passed the same way as a
 * fixed one.
 */
export interface AlgorithmDatabase {
  /** Multi-statement DDL and pragmas. No parameters, by design. */
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params?: readonly SqlBindValue[]): Promise<SqlRunResult>;
  getFirstAsync<TRow>(source: string, params?: readonly SqlBindValue[]): Promise<TRow | null>;
  getAllAsync<TRow>(source: string, params?: readonly SqlBindValue[]): Promise<TRow[]>;
  /**
   * §6.3: applying invalidations, merging candidates and advancing the cursors
   * happen in one transaction or not at all. A reservoir that dropped the
   * withdrawn posts but failed to record the cursor would ask for them again on
   * the next sync and put them back.
   */
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

/**
 * The four opaque positions a sync carries.
 *
 * `policy` is not a lane — it marks how far this device has caught up on
 * hide / delete / block events. It lives in the same table because it has
 * exactly the same shape and lifetime, not because it supplies anything.
 */
export const CURSOR_STREAMS = ['following', 'channels', 'explore', 'policy'] as const;

export type CursorStream = CandidateLane | 'policy';

export interface LaneCursorState {
  cursor: string | null;
  /** This stream has no more to give under `cursor`. */
  exhausted: boolean;
  /**
   * Oldest post body this stream could have reached, as measured by the server.
   * `null` when there is no measured cutoff — the UI says nothing about
   * coverage rather than printing a confident date (same contract as
   * `SearchResponse.coveredSince`).
   */
  coveredSince: number | null;
  updatedAt: number;
}

export type ReservoirCursors = Record<CursorStream, LaneCursorState>;

/** The three cursor-shaped fields of a `CandidateResponse`, together. */
export interface CursorAdvance {
  cursor: CandidateCursor;
  exhausted: CandidateExhaustion;
  coveredSince: CandidateCoverage;
}

/** One row of the reservoir, back in the shape the ranker wants. */
export interface ReservoirEntry {
  post: Post;
  /**
   * Every lane this post arrived on. One body, several reasons (§5.3) — a post
   * that came down both Following and a subscribed source keeps both, because
   * the card names the supply path and dropping one would make it name the
   * wrong one.
   */
  deliveryReasons: DeliveryReason[];
  /** When *this device* got it. The retention clock, not the author's. */
  receivedAt: number;
}

/** Everything one successful sync writes, in the order §6.3 requires. */
export interface SyncCommit {
  invalidations: CandidateInvalidations;
  candidates: readonly Candidate[];
  cursors: CursorAdvance;
  /** This device's clock when the response landed. */
  receivedAt: number;
}

/**
 * What a cup has already done with a post.
 *
 * Per cup, not per profile: §6.1 says deleting a cup must not take the shared
 * candidates with it, and two cups looking at the same reservoir have to be
 * able to disagree about what has been seen.
 */
export type CupHistoryState = 'shown' | 'dismissed';
