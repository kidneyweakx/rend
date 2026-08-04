// The two halves of storage, handed around together.
//
// D1 holds everything a request filters, sorts, counts or joins on. R2 holds the
// post bodies. Most storage functions need one or the other, but posts need
// both — the index row and the archived text — and threading two parameters
// through every call site invites getting the order wrong at exactly one of
// them. See spec.md §2.1 for why the split is where it is.

import type { Env } from '../env';

export interface Store {
  db: D1Database;
  bucket: R2Bucket;
}

export function storeFor(env: Env): Store {
  return { db: env.XREND_DB, bucket: env.XREND_BUCKET };
}
