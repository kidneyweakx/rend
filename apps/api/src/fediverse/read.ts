// One way to ask "what is public at this source right now", whichever protocol
// the source happens to speak.
//
// Callers — the ingest cron and the subscribe-time probe — deal in `SourceRef`
// and never in endpoints. That matters because the two readers fail for
// genuinely different reasons and both have to be able to say so: a tag source
// on g0v.social is `auth_required` forever, and telling someone it was
// unreachable would send them to check a hostname that is fine.

import type { SourceProblem, SourceRef } from '@repo/core';
import { readTagTimeline } from './mastodon';
import { readOutbox } from './outbox';
import type { RemoteNote } from './ingest';

export type SourceRead =
  | { ok: true; notes: RemoteNote[]; sampled: number; skipped: Record<string, number> }
  | { ok: false; problem: SourceProblem };

export async function readSource(ref: SourceRef): Promise<SourceRead> {
  if (ref.kind === 'tag') return readTagTimeline(ref.host, ref.tag);

  const read = await readOutbox(ref.host, ref.user);
  if (!read.ok) return read;
  return {
    ok: true,
    notes: read.notes,
    sampled: read.sampled,
    // Coarser than the tag path on purpose. `outbox.ts` drops an activity for
    // any of eight ActivityPub-specific reasons and threading each one out to a
    // counter would be more bookkeeping than the log is worth; what a reader of
    // the log needs is that we looked at N and could use M.
    skipped: read.sampled > read.notes.length ? { unusable: read.sampled - read.notes.length } : {},
  };
}

/**
 * What software a host runs, straight from its own nodeinfo.
 *
 * Only ever used to *describe* a server to someone choosing one — never to
 * decide which reader to use. Deciding from this would mean guessing that every
 * Mastodon serves public timelines, which g0v.social disproves. The reader is
 * chosen by what the source is, and whether it works is settled by trying it.
 *
 * `null` when nodeinfo is absent or unreadable: this is a real fact about a real
 * server or it is nothing (rule 8).
 */
export async function readSoftware(host: string): Promise<string | null> {
  try {
    const discovery = await fetch(`https://${host}/.well-known/nodeinfo`, {
      headers: { accept: 'application/json', 'user-agent': 'xrend/0.1 (+fediverse ingest)' },
      signal: AbortSignal.timeout(5000),
    });
    if (!discovery.ok) return null;

    const links = (await discovery.json()) as { links?: { rel?: string; href?: string }[] };
    const href = links.links?.filter((link) => typeof link.href === 'string').at(-1)?.href;
    if (!href) return null;
    // Must stay on the host that told us about it.
    if (new URL(href).hostname.toLowerCase() !== host) return null;

    const document = await fetch(href, {
      headers: { accept: 'application/json', 'user-agent': 'xrend/0.1 (+fediverse ingest)' },
      signal: AbortSignal.timeout(5000),
    });
    if (!document.ok) return null;

    const info = (await document.json()) as { software?: { name?: unknown } };
    return typeof info.software?.name === 'string' ? info.software.name : null;
  } catch {
    return null;
  }
}
