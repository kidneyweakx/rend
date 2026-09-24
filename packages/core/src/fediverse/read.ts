// One way to ask "what is public at this source right now", whichever protocol
// the source happens to speak.
//
// Callers — the ingest cron and the subscribe-time probe — deal in `SourceRef`
// and never in endpoints. That matters because the two readers fail for
// genuinely different reasons and both have to be able to say so: a tag source
// on g0v.social is `auth_required` forever, and telling someone it was
// unreachable would send them to check a hostname that is fine.

import type { SourceProblem } from '../schemas';
import type { SourceRef } from '../sources';
import { fetchText, type FediverseReadOptions } from './http';
import type { RemoteNote } from './ingest';
import { readAccountStatuses, readTagTimeline } from './mastodon';
import { readOutbox } from './outbox';
import type { CoveredWindow } from './window';

export type SourceRead =
  | {
      ok: true;
      notes: RemoteNote[];
      sampled: number;
      skipped: Record<string, number>;
      /** See `window.ts` — the span this read can vouch for. */
      window: CoveredWindow | null;
    }
  | { ok: false; problem: SourceProblem };

export async function readSource(
  ref: SourceRef,
  options: FediverseReadOptions = {}
): Promise<SourceRead> {
  if (ref.kind === 'tag') return readTagTimeline(ref.host, ref.tag, options);

  const read = await readOutbox(ref.host, ref.user, options);
  if (!read.ok) {
    // An instance in "authorized fetch" mode refuses unsigned outbox reads but
    // still serves the same person's public posts through its client API. That
    // is not substituting one source for another — it is the same account's
    // same posts through a second door — so it is tried, and if that door is
    // shut too the original, truer answer is the one reported.
    if (read.problem !== 'auth_required') return read;
    const viaApi = await readAccountStatuses(ref.host, ref.user, options);
    return viaApi.ok ? viaApi : read;
  }
  return {
    ok: true,
    notes: read.notes,
    sampled: read.sampled,
    // Coarser than the tag path on purpose. `outbox.ts` drops an activity for
    // any of eight ActivityPub-specific reasons and threading each one out to a
    // counter would be more bookkeeping than the log is worth; what a reader of
    // the log needs is that we looked at N and could use M.
    skipped: read.sampled > read.notes.length ? { unusable: read.sampled - read.notes.length } : {},
    window: read.window,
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
export async function readSoftware(
  host: string,
  options: FediverseReadOptions = {}
): Promise<string | null> {
  const read = (url: string) =>
    fetchText(url, { accept: 'application/json' }, { timeoutMs: 5000, maxBytes: 256 * 1024, ...options });
  try {
    const discovery = await read(`https://${host}/.well-known/nodeinfo`);
    if (!discovery.ok) return null;

    const links = JSON.parse(discovery.text) as { links?: { rel?: string; href?: string }[] };
    const href = links.links?.filter((link) => typeof link.href === 'string').at(-1)?.href;
    if (!href) return null;
    // Must stay on the host that told us about it.
    if (new URL(href).hostname.toLowerCase() !== host) return null;

    const document = await read(href);
    if (!document.ok) return null;

    const info = JSON.parse(document.text) as { software?: { name?: unknown } };
    return typeof info.software?.name === 'string' ? info.software.name : null;
  } catch {
    return null;
  }
}
