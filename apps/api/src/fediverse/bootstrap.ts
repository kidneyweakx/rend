// Pulling public fediverse posts in — the cron that keeps the feed fed.
//
// Two sets of sources run every round:
//
//   operator  declared in `FEDIVERSE_SOURCES`. Few, curated, and always run.
//             This is what a brand-new instance scrolls on before it has users.
//   user      whatever people subscribed to. Many, unbounded, and run oldest-
//             first on a fixed budget per round.
//
// The budget is the interesting part. Every source is a request to somebody
// else's server made in xrend's name, and matters.town in particular starts
// refusing after a few dozen in quick succession. So a round takes the N most
// overdue sources rather than all of them, and reports how many it left — a
// scheduler that quietly serves the same twelve subscriptions forever while the
// thirteenth never runs looks identical in the logs to one that is keeping up.
//
// Three more things keep that traffic polite (see `dueSources`, `backoffFor`):
// a source that failed rests before it is asked again, exponentially for a
// transient failure and for a day for a refusal; a round takes at most one
// subscribed source per host; and the round's requests are ordered so the same
// host is not hit twice in a row where that can be avoided.
//
// Everything goes through `ingestNote`, which refuses hot posts outright, cools
// warm ones, and always keeps the author's original text and a link to the
// canonical post. See the notes in ingest.ts — this is other people's writing.
// And every successful read also reconciles what the source already brought in
// (`reconcile.ts`): a poll that only ever adds is how a deleted post outlives
// its author's decision.

import { storeFor } from '../storage/store';
import type { PostCategory, SourceProblem, SourceRead, SourceRef } from '@repo/core';
import { formatSource, readSource, sourceId } from '@repo/core';
import type { Env } from '../env';
import { associatePostSource, putPost } from '../storage/posts';
import { findIngested, markIngested } from '../storage/fediverse';
import { countSourceBacklog, dueSources, recordSourceRun } from '../storage/sources';
import { anyViolentMode } from '../storage/users';
import { operatorSources } from './config';
import { ingestNote } from './ingest';
import { reconcileSource } from './reconcile';

/**
 * Subscribed sources polled per round, on top of the operator's own.
 *
 * The cron fires every 15 minutes, so twelve here is ~48 sources an hour. Sized
 * against the slowest thing in the loop — a source is one or two HTTP round
 * trips plus up to twenty archived-body, D1-index and dedupe-marker writes —
 * rather than against a subrequest ceiling nobody is near.
 */
const USER_SOURCES_PER_RUN = 12;

export interface IngestSummary {
  imported: number;
  skipped: Record<string, number>;
  /** Sources actually polled this round. */
  sources: number;
  /**
   * Subscribed sources that were due and did not fit — the per-round budget, or
   * another source on the same host already went this round.
   */
  deferred: number;
  /**
   * Subscribed sources resting after a failure. Separate from `deferred` on
   * purpose: one is us being slow, the other is somebody else's server being
   * down or saying no, and a log that adds them up cannot tell you which.
   */
  backingOff: number;
  /** Previously imported posts that are gone upstream, or now fail the import policy. */
  withdrawn: number;
  /** Previously imported posts whose upstream wording changed and was re-imported. */
  updated: number;
  failures: string[];
}

interface Job {
  ref: SourceRef;
  category: PostCategory;
  /**
   * Set for subscribed sources only — operator sources are not in the registry,
   * so there is no row to record a run against. It is *not* what tags the post:
   * that is `sourceId(ref)`, which every source has.
   */
  registryId: string | null;
  /**
   * Take hot posts too, uncooled and marked `raw`.
   *
   * True only while some account has 暴力模式 on. The archive does not
   * accumulate uncooled content just in case — with nobody asking, the cooler's
   * refusal is the whole behaviour, as it has always been.
   */
  allowRaw: boolean;
  /**
   * The operator's source ids, which are polled but live in env rather than the
   * registry — reconciliation needs to know every source that still looks.
   */
  operatorSourceIds: readonly string[];
}

function emptySummary(): IngestSummary {
  return {
    imported: 0,
    skipped: {},
    sources: 0,
    deferred: 0,
    backingOff: 0,
    withdrawn: 0,
    updated: 0,
    failures: [],
  };
}

/**
 * Order jobs so consecutive requests go to different hosts where possible.
 *
 * Round-robin over hosts in first-seen order, so the operator's sources still
 * lead and each host's own sources keep their relative order. Two sources on
 * one host still both run — spacing them is the point, not dropping one.
 */
export function spreadByHost<T extends { ref: SourceRef }>(jobs: readonly T[]): T[] {
  const byHost = new Map<string, T[]>();
  for (const job of jobs) {
    const host = job.ref.host.toLowerCase();
    const queue = byHost.get(host);
    if (queue) queue.push(job);
    else byHost.set(host, [job]);
  }
  const queues = [...byHost.values()];
  const spread: T[] = [];
  while (spread.length < jobs.length) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next) spread.push(next);
    }
  }
  return spread;
}

/**
 * Poll one source and bring the archive in line with it.
 *
 * `prefetched` is a read somebody already made — subscribing reads the source
 * once to prove it answers, and ingesting that same read is the difference
 * between one request to a stranger's server and three.
 */
async function runJob(
  env: Env,
  job: Job,
  summary: IngestSummary,
  prefetched?: SourceRead
): Promise<void> {
  const bucket = env.XREND_BUCKET;
  const store = storeFor(env);
  const label = formatSource(job.ref);
  const count = (reason: string) => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
  };

  const read = prefetched ?? (await readSource(job.ref));
  if (!read.ok) {
    summary.failures.push(`${label}: ${read.problem}`);
    if (job.registryId) {
      await recordSourceRun(
        store,
        job.registryId,
        { imported: 0, problem: read.problem, failed: true },
        Date.now()
      );
    }
    return;
  }

  // What the reader itself dropped — boosts, replies, content warnings — folded
  // into the same tally as what ingest drops, so one log line accounts for
  // every post that was looked at and did not arrive.
  for (const [reason, times] of Object.entries(read.skipped)) {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + times;
  }

  const canonicalSourceId = sourceId(job.ref);

  // Before the imports, so a post imported a moment ago is not immediately
  // re-checked against the read it came from.
  const reconciled = await reconcileSource(store, {
    ref: job.ref,
    sourceId: canonicalSourceId,
    window: read.window,
    notes: read.notes,
    operatorSourceIds: job.operatorSourceIds,
    allowRaw: job.allowRaw,
    now: Date.now(),
  });
  summary.withdrawn += reconciled.withdrawn;
  summary.updated += reconciled.updated;

  let imported = 0;
  for (const note of read.notes) {
    const ingestedPostId = await findIngested(bucket, note.objectId, note.url);
    if (ingestedPostId) {
      // Dedupe means one body, not one acquisition path. Record the source that
      // found this existing object before skipping it. This does not close the
      // pre-existing race where concurrent jobs both miss the R2 marker.
      await associatePostSource(store, ingestedPostId, canonicalSourceId);
      count('already_ingested');
      continue;
    }

    const result = ingestNote(note, job.category, { allowRaw: job.allowRaw });
    if (!result.ok) {
      count(result.reason);
      continue;
    }

    // Derived from the ref, not from `registryId`: an operator source is not in
    // the registry but its posts still have to be listable by source, or the
    // 訂閱 tab has nothing to show before anyone has subscribed to anything.
    const post = { ...result.post, sourceId: canonicalSourceId };
    await putPost(store, post);
    if (post.raw) count('raw');
    await markIngested(bucket, note.objectId, post.id, note.url);
    imported += 1;
  }

  summary.imported += imported;
  if (job.registryId) {
    // `empty` rather than `null` when a round reached the source and found
    // nothing new: the subscription screen can then say 「這次沒有新的」
    // instead of implying a fetch that never happened. Still a success — it
    // clears any backoff.
    const problem: SourceProblem | null = imported === 0 && read.sampled === 0 ? 'empty' : null;
    await recordSourceRun(store, job.registryId, { imported, problem }, Date.now());
  }
}

/**
 * Pull one round.
 *
 * A source that fails is recorded and the rest still run — one unreachable
 * instance must not stop the others, and on a list that includes whatever
 * strangers subscribed to, one of them being down is the normal case.
 */
export async function runIngest(env: Env): Promise<IngestSummary> {
  const summary = emptySummary();
  const store = storeFor(env);
  const now = Date.now();

  // One partial-index lookup per round rather than a scan of every account —
  // see `anyViolentMode`.
  const [due, backlog, allowRaw] = await Promise.all([
    dueSources(store, USER_SOURCES_PER_RUN, { now }),
    countSourceBacklog(store, now),
    anyViolentMode(store),
  ]);

  const operator = operatorSources(env);
  const operatorSourceIds = operator.map((source) => sourceId(source.ref));
  const jobs: Job[] = operator.map((source) => ({
    ref: source.ref,
    category: source.category,
    registryId: null,
    allowRaw,
    operatorSourceIds,
  }));
  for (const source of due) {
    jobs.push({
      ref: source.ref,
      category: source.category,
      registryId: source.id,
      allowRaw,
      operatorSourceIds,
    });
  }

  summary.sources = jobs.length;
  summary.backingOff = backlog.backingOff;
  summary.deferred = Math.max(0, backlog.registered - backlog.backingOff - due.length);
  if (jobs.length === 0) return summary;

  for (const job of spreadByHost(jobs)) {
    try {
      await runJob(env, job, summary);
    } catch (error) {
      summary.failures.push(`${formatSource(job.ref)}: ${String(error)}`);
    }
  }

  return summary;
}

/**
 * Poll one source right now, outside the cron.
 *
 * Used when somebody subscribes: waiting up to fifteen minutes to find out
 * whether a source produces anything is a bad first impression. Pass the read
 * the subscribe route already made, and this makes no request of its own.
 */
export async function runSourceNow(
  env: Env,
  ref: SourceRef,
  category: PostCategory,
  read?: SourceRead
): Promise<IngestSummary> {
  const summary = emptySummary();
  summary.sources = 1;
  const allowRaw = await anyViolentMode(storeFor(env));
  await runJob(
    env,
    {
      ref,
      category,
      registryId: sourceId(ref),
      allowRaw,
      operatorSourceIds: operatorSources(env).map((source) => sourceId(source.ref)),
    },
    summary,
    read
  );
  return summary;
}
