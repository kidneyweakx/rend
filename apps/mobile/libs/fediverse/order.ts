// 試喝 and 點這杯 — tasting a source, then ordering it.
//
// The menu, a branch page and search all end in the same two steps that the
// add screen always had: ask the source whether it can be read, then put it on
// a list. This is those two steps with no screen attached, so every door into
// 聯邦訂閱 keeps the add screen's rules:
//
// - **Nothing is ordered untasted.** `order()` refuses a source that has not
//   been probed in this session with a readable answer. A menu line is a claim
//   from the day it was written; the probe is today's answer.
// - **Where it goes is the person's choice** (`FetchMode`), defaulting to this
//   phone. A guest has only this phone.
// - **A device taste is reused.** Confirming imports from the read the taste
//   already made — asking the same server twice in ten seconds is how a phone
//   gets rate-limited, and matters.town does exactly that.
//
// The taste also returns what *would* land: the notes run through the same
// `prepareRemoteNote` the importer uses, so the three sample cups on screen are
// the cooled words that will actually be in the feed — not a preview of the
// remote original. A server-side taste has no notes to show (the server keeps
// its own read) and the sheet says so rather than inventing a sample.

import {
  addTopping,
  prepareRemoteNote,
  remoteAuthorId,
  sourceHandle,
  sourceId,
  type CupsState,
  type PostCategory,
  type PreparedRemotePost,
  type SourceProbeResponse,
  type SourceRead,
  type SourceRef,
  type Topping,
} from '@repo/core';
import { localProfileKey } from '../algorithm/profile';
import { ApiError, type ApiErrorCode } from '../api/client';
import { probeSource, subscribeToSource } from '../api/xrend';
import { acceptMoreOption } from '../feedback/post-feedback';
import { invalidateFeed } from '../feed/use-feed';
import { prefs } from '../storage';
import { addDeviceSourceSync, readDeviceSourcesSync, type FetchMode } from './device-sources';
import { probeOnDevice } from './probe';
import { importProbeRead, syncDeviceSources } from './runner';

export interface Taste {
  where: FetchMode;
  probe: SourceProbeResponse;
  /** Up to three posts exactly as they would land. Empty for a server taste. */
  sample: PreparedRemotePost[];
  /** Kept for `order()`; never rendered. */
  read: SourceRead | null;
}

export type TasteResult = { ok: true; taste: Taste } | { ok: false; error: ApiErrorCode };

const SAMPLE_SIZE = 3;

export async function tasteSource(
  ref: SourceRef,
  category: PostCategory,
  where: FetchMode,
  signal?: AbortSignal
): Promise<TasteResult> {
  try {
    if (where === 'device') {
      const { response, read } = await probeOnDevice(ref, category);
      const now = Date.now();
      const sample = read.ok
        ? read.notes
            .flatMap((note) => {
              const prepared = prepareRemoteNote(note, category, { now });
              return prepared.ok ? [prepared.post] : [];
            })
            .slice(0, SAMPLE_SIZE)
        : [];
      return { ok: true, taste: { where, probe: response, sample, read } };
    }
    const response = await probeSource(ref, signal);
    return { ok: true, taste: { where, probe: response, sample: [], read: null } };
  } catch (caught) {
    return { ok: false, error: caught instanceof ApiError ? caught.code : 'unknown' };
  }
}

export type OrderResult =
  | { ok: true; where: FetchMode }
  | { ok: false; reason: 'untasted' | 'unreadable' | 'duplicate' | 'full' }
  | { ok: false; reason: 'api'; error: ApiErrorCode };

/** Put a tasted source on the list it was tasted for. */
export async function orderSource(
  ref: SourceRef,
  category: PostCategory,
  taste: Taste | null
): Promise<OrderResult> {
  if (!taste || taste.probe.id !== sourceId(ref)) return { ok: false, reason: 'untasted' };
  if (!taste.probe.readable) return { ok: false, reason: 'unreadable' };

  if (taste.where === 'device') {
    const added = addDeviceSourceSync(prefs, localProfileKey(prefs), { source: ref, category });
    if (!added.ok) return { ok: false, reason: added.reason };
    // The import is a bonus on top of the list write, which already happened:
    // if it fails, the next feed refresh reads the source anyway.
    try {
      if (taste.read) await importProbeRead(added.source, taste.read);
      else await syncDeviceSources();
    } catch {
      // The list is the commitment; the first read can come later.
    }
    invalidateFeed();
    return { ok: true, where: 'device' };
  }

  try {
    await subscribeToSource(ref, category);
    invalidateFeed();
    return { ok: true, where: 'server' };
  } catch (caught) {
    return { ok: false, reason: 'api', error: caught instanceof ApiError ? caught.code : 'unknown' };
  }
}

/** Whether this phone's own list already has it. The server list is async. */
export function isOnDeviceList(ref: SourceRef): boolean {
  const id = sourceId(ref);
  return readDeviceSourcesSync(prefs, localProfileKey(prefs)).some((entry) => entry.id === id);
}

/**
 * The topping a source becomes when someone also wants it 加料到這杯 (§10.3):
 * a tag is a 珍珠 (semantic), an account is a 布丁 (person, keyed by the same
 * `remote:@user@host` id the importer gives its posts).
 */
export function toppingForSource(ref: SourceRef, id: string, displayName?: string | null): Topping {
  if (ref.kind === 'tag') {
    return {
      id,
      kind: 'semantic',
      label: Array.from(`#${ref.tag}`).slice(0, 24).join(''),
      strength: 'normal',
      target: ref.tag,
      createdBy: 'user',
    };
  }
  const handle = sourceHandle(ref) ?? `@${ref.user}@${ref.host}`;
  return {
    id,
    kind: 'person',
    label: Array.from(displayName?.trim() || `@${ref.user}`).slice(0, 24).join(''),
    strength: 'normal',
    target: remoteAuthorId(handle),
    createdBy: 'user',
  };
}

export type CupToppingResult = 'added' | 'duplicate' | 'full' | 'failed';

/**
 * Add the source's topping to one cup, applied at once with a revision bump —
 * the same explicit-accept path 「多一點」 uses. Five already is `full`: the
 * caller points at the cup editor's replace flow instead of choosing a victim.
 */
export function addSourceTopping(
  state: CupsState,
  cupId: string,
  topping: Topping,
  save: (next: CupsState) => void
): CupToppingResult {
  const cup = state.cups.find((candidate) => candidate.id === cupId);
  if (!cup) return 'failed';
  const probe = addTopping(cup, topping);
  if (probe.kind === 'duplicate') return 'duplicate';
  if (probe.kind === 'replace_required') return 'full';
  const result = acceptMoreOption(state, cupId, topping, Date.now());
  if (result.kind !== 'applied') return result.kind === 'duplicate' ? 'duplicate' : 'failed';
  save(result.state);
  return 'added';
}
