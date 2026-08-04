// 站台目錄 — browsing the fediverse for somewhere to read, via FediDB.
//
// FediDB (fedidb.org) crawls the network and publishes what it found. xrend
// proxies it rather than letting the app call it directly for three reasons:
// the app has exactly one place that makes requests, the response gets parsed
// through our own schema so a change on their side surfaces as an error instead
// of as `undefined` on a card, and their numbers get labelled as theirs.
//
// What this is not: a ranking. The list arrives in FediDB's order, which is by
// user count, and xrend passes it through unchanged rather than pretending to
// have an opinion about which servers are good. Note the shape of that — a
// directory of other people's communities sorted by size is the one place a
// leaderboard is somebody else's editorial choice rather than ours, and
// re-sorting it by something xrend made up would be worse, not better.
//
// FediDB has no per-domain lookup and no search, so a domain someone already
// knows goes through `POST /v1/sources/probe` instead — which is the more
// truthful answer anyway, since it asks the server itself.

import type { DirectoryResponse, DirectoryServer } from '@repo/core';
import { DirectoryResponseSchema } from '@repo/core';
import { Hono } from 'hono';
import * as v from 'valibot';
import type { AppBindings } from '../env';
import { ApiError } from '../http';
import { limitFeedReads } from '../middleware/rate-limit';
import { optionalSession } from '../session';
import { validate } from './validate';

export const directoryRoutes = new Hono<AppBindings>();

const FEDIDB_BASE = 'https://api.fedidb.org/v1/servers';
const PAGE_SIZE = 20;
const FETCH_TIMEOUT_MS = 8000;

const DirectoryQuerySchema = v.object({
  /** FediDB's opaque cursor, passed straight back. */
  cursor: v.optional(v.string()),
  /** Their software slug, e.g. `mastodon`, `misskey`, `pleroma`. */
  software: v.optional(v.pipe(v.string(), v.maxLength(40), v.regex(/^[a-z0-9-]+$/))),
});

interface FediDbServer {
  domain?: unknown;
  description?: unknown;
  open_registration?: unknown;
  software?: { name?: unknown } | null;
  stats?: { status_count?: unknown; user_count?: unknown; monthly_active_users?: unknown } | null;
  last_seen_at?: unknown;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Their row → ours. Every field is copied or dropped; none is derived.
 *
 * A server with no domain is skipped rather than given a placeholder — the
 * domain is the only part that does anything, and a card you cannot subscribe
 * to is furniture pretending to be a choice.
 */
function toServer(raw: FediDbServer): DirectoryServer | null {
  const domain = text(raw.domain)?.toLowerCase();
  if (!domain) return null;

  const lastSeen = text(raw.last_seen_at);
  const lastSeenAt = lastSeen ? Date.parse(lastSeen) : Number.NaN;

  return {
    domain,
    software: text(raw.software?.name),
    description: text(raw.description),
    users: count(raw.stats?.user_count),
    monthlyActive: count(raw.stats?.monthly_active_users),
    posts: count(raw.stats?.status_count),
    openRegistration:
      typeof raw.open_registration === 'boolean' ? raw.open_registration : null,
    lastSeenAt: Number.isFinite(lastSeenAt) ? lastSeenAt : null,
  };
}

/**
 * `GET /v1/directory/servers` — a page of the fediverse.
 *
 * Fails loudly when FediDB is down. There is no cached list to fall back on and
 * no reason to invent one: an empty directory rendered as if it were the answer
 * would tell someone the fediverse has no servers.
 */
directoryRoutes.get(
  '/servers',
  optionalSession,
  limitFeedReads,
  validate('query', DirectoryQuerySchema),
  async (c) => {
    const { cursor, software } = c.req.valid('query');

    const url = new URL(FEDIDB_BASE);
    url.searchParams.set('limit', String(PAGE_SIZE));
    if (cursor) url.searchParams.set('cursor', cursor);
    if (software) url.searchParams.set('software', software);

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'xrend/0.1 (+server directory)' },
        // A redirect off the endpoint we asked for is not an answer to the
        // question we asked. FediDB does bounce some requests to its own API
        // root, and following that would hand us their homepage's HTML to fail
        // to parse — which reads as "the directory is broken" rather than as
        // what it is.
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new ApiError(502, 'directory_unavailable', '連不上站台目錄，等一下再試。');
    }

    // Its own error, because it is its own situation: the directory is up, it
    // simply will not filter by this. Reporting it as "the directory is down"
    // sends somebody off to check their connection over a working service.
    //
    // 422 is what FediDB answers for a `software` slug it does not accept —
    // `misskey` and `peertube` among them, consistently, and not because of
    // rate limiting. The status depends on the request headers: the same URL
    // under curl's default `Accept` answers 302 instead, which is why a
    // redirect counts as the same thing here. (`response.type` is not part of
    // it: workerd only ever reports `default` or `error`, so an opaque-redirect
    // check would be a comparison that can never be true.)
    const unsupportedFilter =
      response.status === 422 || (response.status >= 300 && response.status < 400);
    if (unsupportedFilter && software) {
      throw new ApiError(502, 'directory_filter', '站台目錄不支援這個篩選。');
    }

    if (!response.ok) {
      throw new ApiError(502, 'directory_unavailable', '站台目錄現在讀不到，等一下再試。');
    }

    let payload: { data?: unknown; meta?: { next_cursor?: unknown } };
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      throw new ApiError(502, 'directory_unavailable', '站台目錄回了看不懂的東西。');
    }

    const rows = Array.isArray(payload.data) ? (payload.data as FediDbServer[]) : [];
    const servers = rows.flatMap((row) => {
      const server = toServer(row);
      return server ? [server] : [];
    });

    const body: DirectoryResponse = {
      servers,
      nextCursor: text(payload.meta?.next_cursor),
      provider: 'fedidb.org',
      generatedAt: Date.now(),
    };
    return c.json(v.parse(DirectoryResponseSchema, body));
  }
);
