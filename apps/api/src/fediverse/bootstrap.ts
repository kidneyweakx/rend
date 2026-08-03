// Pulling public fediverse posts in, so a brand-new instance has something to
// scroll on day one.
//
// Sources are hashtag timelines declared by the operator in
// `FEDIVERSE_TAG_SOURCES`, read through the Mastodon public API — the same
// endpoint any fediverse client uses, no auth, public posts only. Each source
// declares which xrend category it maps to; nothing here guesses.
//
// Everything goes through `ingestNote`, which refuses hot posts outright, cools
// warm ones, and always keeps the author's original text and a link to the
// canonical post. See the notes in ingest.ts — this is other people's writing.
//
// Runs from the cron trigger in wrangler.jsonc.

import type { Env } from '../env';
import { putPost } from '../storage/posts';
import { findIngestedPost, markIngested } from '../storage/fediverse';
import { linkTopics } from '../storage/topics';
import { tagSources, type TagSource } from './config';
import { htmlToText } from './html';
import { ingestNote, type IngestSkipReason, type RemoteNote } from './ingest';

/** Per source, per run. Small on purpose — this is a trickle, not a scrape. */
const POSTS_PER_SOURCE = 20;
const FETCH_TIMEOUT_MS = 6000;

interface MastodonAccount {
  acct?: string;
}

interface MastodonStatus {
  uri?: string;
  url?: string;
  content?: string;
  created_at?: string;
  sensitive?: boolean;
  spoiler_text?: string;
  visibility?: string;
  reblog?: unknown;
  account?: MastodonAccount;
  tags?: { name?: string }[];
}

export interface IngestSummary {
  imported: number;
  skipped: Record<string, number>;
  sources: number;
  failures: string[];
}

function emptySummary(sources: number): IngestSummary {
  return { imported: 0, skipped: {}, sources, failures: [] };
}

function note(status: MastodonStatus, host: string): RemoteNote | null {
  const objectId = status.uri;
  const url = status.url ?? status.uri;
  const acct = status.account?.acct;
  if (!objectId || !url || !acct) return null;

  return {
    objectId,
    url,
    // `acct` is bare for a local account and `user@host` for one the source
    // instance itself federated in.
    handle: acct.includes('@') ? `@${acct}` : `@${acct}@${host}`,
    host: acct.includes('@') ? (acct.split('@')[1] ?? host) : host,
    text: htmlToText(status.content ?? ''),
    topics: (status.tags ?? []).flatMap((tag) => (tag.name ? [tag.name] : [])),
    createdAt: status.created_at ? Date.parse(status.created_at) : Date.now(),
  };
}

function eligible(status: MastodonStatus): IngestSkipReason | null {
  if (status.reblog) return 'boost';
  if (status.visibility && status.visibility !== 'public') return 'not_public';
  // A content warning is a request. Importing the post without the warning would
  // be ignoring it, and xrend has nowhere to put one.
  if (status.sensitive || status.spoiler_text) return 'sensitive';
  return null;
}

async function ingestSource(
  env: Env,
  source: TagSource,
  summary: IngestSummary
): Promise<void> {
  const endpoint =
    `https://${source.host}/api/v1/timelines/tag/${encodeURIComponent(source.tag)}` +
    `?limit=${POSTS_PER_SOURCE}&local=false`;

  const response = await fetch(endpoint, {
    headers: { accept: 'application/json', 'user-agent': 'xrend/0.1 (+fediverse ingest)' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    summary.failures.push(`${source.host}#${source.tag}: HTTP ${response.status}`);
    return;
  }

  const statuses = (await response.json()) as MastodonStatus[];
  if (!Array.isArray(statuses)) {
    summary.failures.push(`${source.host}#${source.tag}: unexpected response shape`);
    return;
  }

  const count = (reason: string) => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
  };

  for (const status of statuses) {
    const rejected = eligible(status);
    if (rejected) {
      count(rejected);
      continue;
    }

    const remote = note(status, source.host);
    if (!remote) {
      count('empty');
      continue;
    }

    if (await findIngestedPost(env.XREND_BUCKET, remote.objectId)) {
      count('already_ingested');
      continue;
    }

    const result = ingestNote(remote, source.category);
    if (!result.ok) {
      count(result.reason);
      continue;
    }

    await putPost(env.XREND_BUCKET, result.post);
    await linkTopics(env.XREND_BUCKET, result.post.id, result.post.topics, {
      heat: result.post.heat.score,
      category: result.post.category,
      createdAt: result.post.createdAt,
    });
    await markIngested(env.XREND_BUCKET, remote.objectId, result.post.id);
    summary.imported += 1;
  }
}

/**
 * Pull one round from every configured source.
 *
 * A source that fails is recorded and the rest still run — one unreachable
 * instance must not stop the others.
 */
export async function runIngest(env: Env): Promise<IngestSummary> {
  const sources = tagSources(env);
  const summary = emptySummary(sources.length);
  if (sources.length === 0) return summary;

  for (const source of sources) {
    try {
      await ingestSource(env, source, summary);
    } catch (error) {
      summary.failures.push(`${source.host}#${source.tag}: ${String(error)}`);
    }
  }

  return summary;
}
