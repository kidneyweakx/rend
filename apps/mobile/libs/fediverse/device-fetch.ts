// The phone reading its own fediverse sources — spec §5.6 "B", now the default.
//
// What this does, per run:
//
//   1. pick the sources that are due, a few at a time, never two in a row from
//      one host (matters.town blocks bursts, and a phone polling someone's
//      server is a guest there);
//   2. read each with the *same* core reader the server's cron uses;
//   3. run every note through the *same* import policy (`prepareRemoteNote`),
//      so a post that would never have reached the feed through the server does
//      not reach it through the phone either;
//   4. reconcile: a post we imported earlier that sits inside the fresh read's
//      covered window and is missing from it is withdrawn (core `window.ts`);
//      one that is still there but changed is updated in place;
//   5. merge what is new into the same reservoir the Candidate API fills, with
//      a delivery reason marked `via: 'device'`.
//
// Nothing here talks to xrend. That is the point of the mode: the reading list
// never leaves the phone. The cost is honest and stated in the settings screen —
// the remote servers see this phone's address, the battery pays for the polls,
// and an upstream delete only lands on the next read rather than being pushed.
//
// Everything is injected (database, clock, fetch) for the reason the rest of
// `libs/algorithm` is: this has to run under `bun test` against real SQL.

import {
  isTransientProblem,
  isWithdrawn,
  prepareRemoteNote,
  readSource,
  remoteAuthorId,
  type Candidate,
  type DeliveryReason,
  type FetchLike,
  type Post,
  type RemoteNote,
  type SourceProblem,
  type SourceRead,
} from '@repo/core';
import { mergeCandidates, removePosts } from '../algorithm/reservoir';
import { CANDIDATE_MAX_AGE_MS } from '../algorithm/retention';
import type { AlgorithmDatabase, SqlBindValue } from '../algorithm/types';
import { sha256Hex } from '../ml/sha256';
import type { DeviceSource } from './device-sources';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Same cadence as the server's cron: a source is read at most every 15 minutes. */
export const DEVICE_FETCH_INTERVAL_MS = 15 * MINUTE_MS;

/**
 * Pull-to-refresh may go early, but not *that* early. A person tugging the feed
 * three times in ten seconds is not asking us to knock on forty doors thrice.
 */
export const DEVICE_FETCH_FORCE_MIN_INTERVAL_MS = 2 * MINUTE_MS;

/** How many sources one run reads. The rest wait, and the summary says so. */
export const DEVICE_SOURCES_PER_RUN = 8;

/** At most this many sources from one host per run. */
export const DEVICE_SOURCES_PER_HOST = 2;

/** Hosts read at the same time. Within a host, reads are sequential. */
const HOST_CONCURRENCY = 3;

/** Transient trouble backs off 15 → 30 → 60 … minutes, capped. */
const TRANSIENT_BACKOFF_CAP_MS = 6 * HOUR_MS;

/**
 * A server that wants credentials, has no such account, or does not speak the
 * protocol will say the same thing in fifteen minutes. Asking once a day keeps
 * the source honest — it may be fixed — without hammering it.
 */
const PERMANENT_BACKOFF_MS = 24 * HOUR_MS;

export const DEVICE_POST_ID_PREFIX = 'dev:';

/**
 * A post this phone fetched itself.
 *
 * Such a post has no row on xrend's server: it cannot be reacted to, reported,
 * or opened by id there. The card uses this to offer only what is true for it —
 * open the original, avoid the author or the source.
 */
export function isDeviceFetchedPost(post: { id: string }): boolean {
  return post.id.startsWith(DEVICE_POST_ID_PREFIX);
}

/**
 * Stable, so the same remote object is the same local post on every read and
 * across sources — and namespaced, so it can never be mistaken for a server id.
 */
export function devicePostId(objectId: string): string {
  return `${DEVICE_POST_ID_PREFIX}${sha256Hex(new TextEncoder().encode(objectId)).slice(0, 32)}`;
}

export interface DeviceSourceState {
  sourceId: string;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastProblem: SourceProblem | null;
  lastSampled: number | null;
  lastImported: number | null;
  failures: number;
  nextRunAt: number;
}

export interface DeviceFetchOptions {
  db: AlgorithmDatabase;
  profileKey: string;
  sources: readonly DeviceSource[];
  /** 暴力模式 — hot posts come in uncooled and marked `raw` instead of being refused. */
  allowRaw: boolean;
  /** Pull-to-refresh: ignore the schedule, but not the minimum interval or a hard backoff. */
  force?: boolean;
  fetch?: FetchLike;
  now?: () => number;
  /** False once the active profile changed; nothing is written after that. */
  isCurrent?: () => boolean;
  perRun?: number;
}

export interface DeviceFetchSummary {
  /** Source ids actually read this run. */
  ran: string[];
  /** Due, but left for the next run by the per-run or per-host budget. */
  deferred: number;
  imported: number;
  updated: number;
  /** Post ids withdrawn because their source no longer carries them. */
  withdrawn: string[];
  problems: Record<string, SourceProblem>;
}

/** Read the run state of every device source this profile has touched. */
export async function readDeviceSourceStates(
  db: AlgorithmDatabase,
  profileKey: string,
): Promise<Map<string, DeviceSourceState>> {
  const rows = await db.getAllAsync<StateRow>(
    `SELECT source_id, last_run_at, last_ok_at, last_problem, last_sampled,
            last_imported, failures, next_run_at
     FROM device_source_state WHERE profile_key = ?`,
    [profileKey],
  );
  return new Map(rows.map((row) => [row.source_id, stateFromRow(row)]));
}

/**
 * Which sources to read now, and how many due ones had to wait.
 *
 * Least recently read first (never-read before everything), so a list longer
 * than one run's budget rotates instead of starving its tail — the same rule
 * the server's `dueSources` follows, for the same reason: quietly serving only
 * the first few and looking caught-up would be the lie.
 */
export function pickDueSources(
  sources: readonly DeviceSource[],
  states: ReadonlyMap<string, DeviceSourceState>,
  now: number,
  { force = false, perRun = DEVICE_SOURCES_PER_RUN }: { force?: boolean; perRun?: number } = {},
): { picked: DeviceSource[]; deferred: number } {
  const due = sources.filter((source) => {
    const state = states.get(source.id);
    if (!state || state.lastRunAt === null) return true;
    const hardBackoff =
      state.lastProblem !== null && !isTransientProblem(state.lastProblem);
    if (force && !hardBackoff) {
      return now - state.lastRunAt >= DEVICE_FETCH_FORCE_MIN_INTERVAL_MS;
    }
    return state.nextRunAt <= now;
  });

  due.sort((left, right) => {
    const a = states.get(left.id)?.lastRunAt ?? -1;
    const b = states.get(right.id)?.lastRunAt ?? -1;
    return a - b || left.addedAt - right.addedAt;
  });

  const perHost = new Map<string, number>();
  const picked: DeviceSource[] = [];
  for (const source of due) {
    if (picked.length >= perRun) break;
    const host = source.source.host;
    const count = perHost.get(host) ?? 0;
    if (count >= DEVICE_SOURCES_PER_HOST) continue;
    perHost.set(host, count + 1);
    picked.push(source);
  }
  return { picked, deferred: due.length - picked.length };
}

export function backoffFor(problem: SourceProblem, failures: number): number {
  if (!isTransientProblem(problem)) return PERMANENT_BACKOFF_MS;
  const exponent = Math.max(0, Math.min(failures - 1, 10));
  return Math.min(DEVICE_FETCH_INTERVAL_MS * 2 ** exponent, TRANSIENT_BACKOFF_CAP_MS);
}

/**
 * The delivery reason a device source puts on its posts.
 *
 * A person is `following`, a room is `subscribed_source` — the same split the
 * server makes, so the ranker, the diagnostics and 無糖's "only what you chose"
 * treat a source identically whichever side fetched it.
 */
export function deviceReasonFor(source: DeviceSource): DeliveryReason {
  return source.source.kind === 'actor'
    ? { kind: 'following', label: `@${source.source.user}@${source.source.host}`, via: 'device' }
    : { kind: 'subscribed_source', sourceId: source.id, via: 'device' };
}

/** The wire `Post` a device import becomes. Zero reactions because there is nowhere to react. */
export function devicePostFrom(
  note: RemoteNote,
  prepared: Extract<ReturnType<typeof prepareRemoteNote>, { ok: true }>['post'],
): Post {
  return {
    id: devicePostId(note.objectId),
    author: { id: remoteAuthorId(note.handle), handle: note.handle },
    text: prepared.text,
    originalText: prepared.originalText,
    category: prepared.category,
    heat: prepared.heat,
    softenedBy: prepared.softenedBy,
    createdAt: prepared.createdAt,
    reactions: { sip: 0, melt: 0, drift: 0 },
    viewerReaction: null,
    topics: prepared.topics,
    remote: prepared.remote,
    images: prepared.images,
    raw: prepared.raw,
    hidden: false,
  };
}

/**
 * Run one round. Never throws for a source's sake — a source that fails is a
 * recorded problem and a backoff, not a failed feed.
 */
export async function runDeviceFetch(options: DeviceFetchOptions): Promise<DeviceFetchSummary> {
  const clock = options.now ?? Date.now;
  const isCurrent = options.isCurrent ?? (() => true);
  const summary: DeviceFetchSummary = {
    ran: [],
    deferred: 0,
    imported: 0,
    updated: 0,
    withdrawn: [],
    problems: {},
  };
  if (options.sources.length === 0) return summary;

  const states = await readDeviceSourceStates(options.db, options.profileKey);
  const { picked, deferred } = pickDueSources(options.sources, states, clock(), {
    force: options.force,
    perRun: options.perRun,
  });
  summary.deferred = deferred;
  if (picked.length === 0) return summary;

  const byHost = new Map<string, DeviceSource[]>();
  for (const source of picked) {
    const list = byHost.get(source.source.host) ?? [];
    list.push(source);
    byHost.set(source.source.host, list);
  }

  const hosts = [...byHost.values()];
  let next = 0;
  const worker = async () => {
    while (next < hosts.length) {
      const group = hosts[next++];
      if (!group) break;
      for (const source of group) {
        if (!isCurrent()) return;
        await runOne(options, source, states.get(source.id) ?? null, clock, isCurrent, summary);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(HOST_CONCURRENCY, hosts.length) }, worker));
  return summary;
}

async function runOne(
  options: DeviceFetchOptions,
  source: DeviceSource,
  previous: DeviceSourceState | null,
  clock: () => number,
  isCurrent: () => boolean,
  summary: DeviceFetchSummary,
): Promise<void> {
  let read: SourceRead;
  try {
    read = await readSource(source.source, { fetch: options.fetch });
  } catch {
    // The readers are written not to throw; this is for the one that does.
    read = { ok: false, problem: 'unreachable' };
  }
  if (!isCurrent()) return;
  summary.ran.push(source.id);

  const outcome = await applyDeviceRead({
    db: options.db,
    profileKey: options.profileKey,
    source,
    read,
    previous,
    allowRaw: options.allowRaw,
    now: clock(),
    isCurrent,
  });
  summary.imported += outcome.imported;
  summary.updated += outcome.updated;
  summary.withdrawn.push(...outcome.withdrawn);
  if (outcome.problem) summary.problems[source.id] = outcome.problem;
}

export interface ApplyDeviceReadInput {
  db: AlgorithmDatabase;
  profileKey: string;
  source: DeviceSource;
  read: SourceRead;
  previous: DeviceSourceState | null;
  allowRaw: boolean;
  now: number;
  isCurrent?: () => boolean;
}

export interface ApplyDeviceReadOutcome {
  imported: number;
  updated: number;
  withdrawn: string[];
  problem: SourceProblem | null;
}

/**
 * Everything after the network: policy, reconcile, merge, and the run state.
 *
 * Exported separately so adding a source can import from the very read its
 * probe already made — asking the same server twice in ten seconds for the
 * same page is the kind of thing that gets a phone rate-limited.
 */
export async function applyDeviceRead(input: ApplyDeviceReadInput): Promise<ApplyDeviceReadOutcome> {
  const { db, profileKey, source, read, previous, now } = input;
  const isCurrent = input.isCurrent ?? (() => true);
  const outcome: ApplyDeviceReadOutcome = { imported: 0, updated: 0, withdrawn: [], problem: null };

  if (!read.ok) {
    const failures = (previous?.failures ?? 0) + 1;
    outcome.problem = read.problem;
    await writeState(db, profileKey, {
      sourceId: source.id,
      lastRunAt: now,
      lastOkAt: previous?.lastOkAt ?? null,
      lastProblem: read.problem,
      lastSampled: previous?.lastSampled ?? null,
      lastImported: previous?.lastImported ?? null,
      failures,
      nextRunAt: now + backoffFor(read.problem, failures),
    });
    return outcome;
  }

  // Decide every note now, outside the transaction: this is the CPU part.
  const accepted: { note: RemoteNote; post: Post }[] = [];
  for (const note of read.notes) {
    const prepared = prepareRemoteNote(note, source.category, { allowRaw: input.allowRaw, now });
    if (!prepared.ok) continue;
    accepted.push({ note, post: devicePostFrom(note, prepared.post) });
  }
  const present = new Set(accepted.map(({ note }) => note.objectId));
  const reason = deviceReasonFor(source);
  const oldest = now - CANDIDATE_MAX_AGE_MS;

  await db.withTransactionAsync(async () => {
    if (!isCurrent()) return;

    // 4. Reconcile inside the window this read can vouch for.
    if (read.window) {
      const marked = await db.getAllAsync<MarkerRow>(
        `SELECT object_id, post_id, created_at FROM device_imports
         WHERE profile_key = ? AND source_id = ? AND created_at BETWEEN ? AND ?`,
        [profileKey, source.id, read.window.oldest, read.window.newest],
      );
      const gone = marked.filter((row) =>
        isWithdrawn({ objectId: row.object_id, createdAt: row.created_at }, read.window, present),
      );
      if (gone.length > 0) {
        const goneIds = gone.map((row) => row.object_id);
        await db.runAsync(
          `DELETE FROM device_imports
           WHERE profile_key = ? AND source_id = ? AND object_id IN (${placeholders(goneIds.length)})`,
          [profileKey, source.id, ...goneIds],
        );
        // Only withdraw the post if no other device source still carries it —
        // a post on two tags that left one of them is still on the other.
        const stillCarried = await db.getAllAsync<{ object_id: string }>(
          `SELECT DISTINCT object_id FROM device_imports
           WHERE profile_key = ? AND object_id IN (${placeholders(goneIds.length)})`,
          [profileKey, ...goneIds],
        );
        const carried = new Set(stillCarried.map((row) => row.object_id));
        const withdrawn = gone.filter((row) => !carried.has(row.object_id)).map((row) => row.post_id);
        await removePosts(db, profileKey, withdrawn);
        await db.runAsync(
          `DELETE FROM candidate_reasons WHERE profile_key = ? AND reason_key = ?
             AND post_id IN (${placeholders(gone.length)})`,
          [profileKey, deviceReasonKeyOf(reason), ...gone.map((row) => row.post_id)],
        );
        outcome.withdrawn.push(...withdrawn);
      }
    }

    if (accepted.length === 0) return;

    // What this profile has already imported, from any device source.
    const objectIds = accepted.map(({ note }) => note.objectId);
    const urls = accepted.map(({ note }) => note.url);
    const known = await db.getAllAsync<{ object_id: string; url: string; source_id: string }>(
      `SELECT object_id, url, source_id FROM device_imports
       WHERE profile_key = ?
         AND (object_id IN (${placeholders(objectIds.length)}) OR url IN (${placeholders(urls.length)}))`,
      [profileKey, ...objectIds, ...urls],
    );
    const knownObjects = new Map<string, Set<string>>();
    const knownUrls = new Map<string, string>();
    for (const row of known) {
      const sources = knownObjects.get(row.object_id) ?? new Set<string>();
      sources.add(row.source_id);
      knownObjects.set(row.object_id, sources);
      knownUrls.set(row.url, row.object_id);
    }

    const existingBodies = await readBodies(
      db,
      profileKey,
      accepted.filter(({ note }) => knownObjects.has(note.objectId)).map(({ post }) => post.id),
    );

    const fresh: Candidate[] = [];
    for (const { note, post } of accepted) {
      const carriers = knownObjects.get(note.objectId);
      if (carriers) {
        // 4b. Still there — refresh the body if the author edited it, and make
        // sure this source's reason is on it (it may have come in via another).
        const existing = existingBodies.get(post.id);
        if (existing && changed(existing, post)) {
          await db.runAsync(
            `UPDATE candidates SET body = ?, created_at = ? WHERE profile_key = ? AND post_id = ?`,
            [
              JSON.stringify({ ...post, createdAt: existing.createdAt }),
              existing.createdAt,
              profileKey,
              post.id,
            ],
          );
          outcome.updated += 1;
        }
        if (!carriers.has(source.id)) {
          if (existing) {
            await db.runAsync(INSERT_REASON, [
              profileKey,
              post.id,
              deviceReasonKeyOf(reason),
              JSON.stringify(reason),
            ]);
          }
          await insertMarker(db, profileKey, source.id, note, post, now);
        }
        continue;
      }

      // Same canonical URL under a different object id: Matters' Article and
      // its companion Note, arriving through two different sources.
      if (knownUrls.has(note.url)) continue;
      // An old post on a quiet account's first page is not news. It still
      // counted as present above, so reconciliation stays correct.
      if (post.createdAt < oldest) continue;

      fresh.push({ post, deliveryReasons: [reason] });
      await insertMarker(db, profileKey, source.id, note, post, now);
      knownUrls.set(note.url, note.objectId);
      outcome.imported += 1;
    }

    await mergeCandidates(db, profileKey, fresh, now);
  });

  if (!isCurrent()) return outcome;
  await writeState(db, profileKey, {
    sourceId: source.id,
    lastRunAt: now,
    lastOkAt: now,
    lastProblem: null,
    lastSampled: read.sampled,
    lastImported: outcome.imported,
    failures: 0,
    nextRunAt: now + DEVICE_FETCH_INTERVAL_MS,
  });
  return outcome;
}

/** Forget a source's run state and markers when it is removed from the list. */
export async function forgetDeviceSource(
  db: AlgorithmDatabase,
  profileKey: string,
  sourceId: string,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'DELETE FROM device_source_state WHERE profile_key = ? AND source_id = ?',
      [profileKey, sourceId],
    );
    // Posts already in the reservoir stay until they age out, the same way
    // unsubscribing on the server does not delete what was already ingested
    // (§16.4). Only the markers go, so re-adding the source starts clean.
    await db.runAsync('DELETE FROM device_imports WHERE profile_key = ? AND source_id = ?', [
      profileKey,
      sourceId,
    ]);
  });
}

/** Posts in the reservoir that a given device source delivered, newest first. */
export async function readDeviceSourcePosts(
  db: AlgorithmDatabase,
  profileKey: string,
  source: DeviceSource,
  limit = 40,
): Promise<Post[]> {
  const rows = await db.getAllAsync<{ body: string }>(
    `SELECT c.body FROM candidates c
     JOIN candidate_reasons r ON r.profile_key = c.profile_key AND r.post_id = c.post_id
     WHERE c.profile_key = ? AND r.reason_key = ?
     ORDER BY c.created_at DESC, c.post_id ASC
     LIMIT ?`,
    [profileKey, deviceReasonKeyOf(deviceReasonFor(source)), limit],
  );
  return rows.flatMap((row) => {
    const post = parseBody(row.body);
    return post ? [post] : [];
  });
}

function deviceReasonKeyOf(reason: DeliveryReason): string {
  // Kept textually in step with `deliveryReasonKey()` in reservoir.ts; the
  // tests assert the two agree.
  switch (reason.kind) {
    case 'following':
      return `device:following:${reason.label}`;
    case 'subscribed_source':
      return `device:subscribed_source:${reason.sourceId}`;
    case 'explore':
      return 'explore';
  }
}

const INSERT_REASON = `
  INSERT INTO candidate_reasons (profile_key, post_id, reason_key, reason)
  VALUES (?, ?, ?, ?)
  ON CONFLICT (profile_key, post_id, reason_key) DO UPDATE SET reason = excluded.reason
`;

async function insertMarker(
  db: AlgorithmDatabase,
  profileKey: string,
  sourceId: string,
  note: RemoteNote,
  post: Post,
  now: number,
): Promise<void> {
  await db.runAsync(
    `INSERT INTO device_imports
       (profile_key, source_id, object_id, url, post_id, created_at, imported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (profile_key, source_id, object_id) DO NOTHING`,
    [profileKey, sourceId, note.objectId, note.url, post.id, post.createdAt, now],
  );
}

async function readBodies(
  db: AlgorithmDatabase,
  profileKey: string,
  postIds: readonly string[],
): Promise<Map<string, Post>> {
  const bodies = new Map<string, Post>();
  if (postIds.length === 0) return bodies;
  const rows = await db.getAllAsync<{ post_id: string; body: string }>(
    `SELECT post_id, body FROM candidates
     WHERE profile_key = ? AND post_id IN (${placeholders(postIds.length)})`,
    [profileKey, ...postIds],
  );
  for (const row of rows) {
    const post = parseBody(row.body);
    if (post) bodies.set(row.post_id, post);
  }
  return bodies;
}

function parseBody(body: string): Post | null {
  try {
    return JSON.parse(body) as Post;
  } catch {
    return null;
  }
}

/** The fields an upstream edit can change. The timestamp is ours to keep. */
function changed(before: Post, after: Post): boolean {
  return (
    before.text !== after.text ||
    before.originalText !== after.originalText ||
    before.softenedBy !== after.softenedBy ||
    before.raw !== after.raw ||
    before.heat.level !== after.heat.level ||
    JSON.stringify(before.topics) !== JSON.stringify(after.topics) ||
    JSON.stringify(before.images) !== JSON.stringify(after.images)
  );
}

async function writeState(
  db: AlgorithmDatabase,
  profileKey: string,
  state: DeviceSourceState,
): Promise<void> {
  const params: SqlBindValue[] = [
    profileKey,
    state.sourceId,
    state.lastRunAt,
    state.lastOkAt,
    state.lastProblem,
    state.lastSampled,
    state.lastImported,
    state.failures,
    state.nextRunAt,
  ];
  await db.runAsync(
    `INSERT INTO device_source_state
       (profile_key, source_id, last_run_at, last_ok_at, last_problem, last_sampled,
        last_imported, failures, next_run_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (profile_key, source_id) DO UPDATE SET
       last_run_at = excluded.last_run_at,
       last_ok_at = excluded.last_ok_at,
       last_problem = excluded.last_problem,
       last_sampled = excluded.last_sampled,
       last_imported = excluded.last_imported,
       failures = excluded.failures,
       next_run_at = excluded.next_run_at`,
    params,
  );
}

interface StateRow {
  source_id: string;
  last_run_at: number | null;
  last_ok_at: number | null;
  last_problem: string | null;
  last_sampled: number | null;
  last_imported: number | null;
  failures: number;
  next_run_at: number;
}

interface MarkerRow {
  object_id: string;
  post_id: string;
  created_at: number;
}

const PROBLEMS: readonly SourceProblem[] = [
  'unreachable',
  'auth_required',
  'not_found',
  'unsupported',
  'empty',
];

function stateFromRow(row: StateRow): DeviceSourceState {
  const problem = PROBLEMS.find((candidate) => candidate === row.last_problem) ?? null;
  return {
    sourceId: row.source_id,
    lastRunAt: row.last_run_at,
    lastOkAt: row.last_ok_at,
    lastProblem: problem,
    lastSampled: row.last_sampled,
    lastImported: row.last_imported,
    failures: row.failures,
    nextRunAt: row.next_run_at,
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

