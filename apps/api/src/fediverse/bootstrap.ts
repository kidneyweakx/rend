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
// Everything goes through `ingestNote`, which refuses hot posts outright, cools
// warm ones, and always keeps the author's original text and a link to the
// canonical post. See the notes in ingest.ts — this is other people's writing.

import { storeFor } from '../storage/store';
import type { PostCategory, SourceProblem, SourceRef } from '@repo/core';
import { formatSource, sourceId } from '@repo/core';
import type { Env } from '../env';
import { associatePostSource, putPost } from '../storage/posts';
import { findIngested, markIngested } from '../storage/fediverse';
import { countSources, dueSources, recordSourceRun } from '../storage/sources';
import { anyViolentMode } from '../storage/users';
import { operatorSources } from './config';
import { ingestNote } from './ingest';
import { readSource } from './read';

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
  /** Subscribed sources that existed but did not fit in the budget. */
  deferred: number;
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
}

function emptySummary(): IngestSummary {
  return { imported: 0, skipped: {}, sources: 0, deferred: 0, failures: [] };
}

async function runJob(env: Env, job: Job, summary: IngestSummary): Promise<void> {
  const bucket = env.XREND_BUCKET;
  const store = storeFor(env);
  const label = formatSource(job.ref);
  const count = (reason: string) => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
  };

  const read = await readSource(job.ref);
  if (!read.ok) {
    summary.failures.push(`${label}: ${read.problem}`);
    if (job.registryId) {
      await recordSourceRun(
        store,
        job.registryId,
        { imported: 0, problem: read.problem },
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

  let imported = 0;
  const canonicalSourceId = sourceId(job.ref);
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
    // instead of implying a fetch that never happened.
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
  const bucket = env.XREND_BUCKET;
  const store = storeFor(env);

  // One partial-index lookup per round rather than a scan of every account —
  // see `anyViolentMode`.
  const [due, registered, allowRaw] = await Promise.all([
    dueSources(store, USER_SOURCES_PER_RUN),
    countSources(store),
    anyViolentMode(store),
  ]);

  const jobs: Job[] = operatorSources(env).map((source) => ({
    ref: source.ref,
    category: source.category,
    registryId: null,
    allowRaw,
  }));
  for (const source of due) {
    jobs.push({
      ref: source.ref,
      category: source.category,
      registryId: source.id,
      allowRaw,
    });
  }

  summary.sources = jobs.length;
  summary.deferred = Math.max(0, registered - due.length);
  if (jobs.length === 0) return summary;

  for (const job of jobs) {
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
 * whether a source produces anything is a bad first impression, and the probe
 * that ran a moment earlier already proved the server answers.
 */
export async function runSourceNow(
  env: Env,
  ref: SourceRef,
  category: PostCategory
): Promise<IngestSummary> {
  const summary = emptySummary();
  summary.sources = 1;
  const allowRaw = await anyViolentMode(storeFor(env));
  await runJob(env, { ref, category, registryId: sourceId(ref), allowRaw }, summary);
  return summary;
}
