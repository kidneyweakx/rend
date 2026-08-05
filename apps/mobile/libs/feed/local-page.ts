export interface LocalPageBatchRequest {
  limit: number;
  offset: number;
}
export interface LocalRankResult<TPost> {
  ranked: readonly TPost[];
}

export interface ScanLocalPageOptions<TEntry, TResult extends LocalRankResult<unknown>> {
  batchSize: number;
  maxScan: number;
  pageSize: number;
  readBatch: (request: LocalPageBatchRequest) => Promise<readonly TEntry[]>;
  rank: (entries: readonly TEntry[]) => Promise<TResult>;
}

export interface ScannedLocalPage<TEntry, TResult> {
  entries: TEntry[];
  hasMore: boolean;
  result: TResult;
}

/**
 * Read enough of the local reservoir to fill a page, even when an earlier
 * batch is entirely removed by hard filters. Filtered candidates are not
 * marked dismissed, so the offset is local to this scan and is deliberately
 * not persisted as a cursor.
 */
export async function scanLocalPage<
  TEntry,
  TResult extends LocalRankResult<unknown>,
>(
  options: ScanLocalPageOptions<TEntry, TResult>,
): Promise<ScannedLocalPage<TEntry, TResult>> {
  const batchSize = Math.max(1, Math.trunc(options.batchSize));
  const maxScan = Math.max(batchSize, Math.trunc(options.maxScan));
  const pageSize = Math.max(0, Math.trunc(options.pageSize));
  const entries: TEntry[] = [];
  let result = await options.rank(entries);
  let offset = 0;
  let hasMore = false;

  while (offset < maxScan) {
    const limit = Math.min(batchSize, maxScan - offset);
    const batch = await options.readBatch({ limit, offset });
    if (batch.length === 0) break;

    entries.push(...batch);
    result = await options.rank(entries);

    const batchFilledRequest = batch.length === limit;
    offset += batch.length;
    hasMore = batchFilledRequest && offset < maxScan;

    if (!batchFilledRequest || result.ranked.length >= pageSize) break;
  }

  return { entries, hasMore, result };
}
