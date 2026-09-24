// Asking a source whether it can be read, from the phone.
//
// The device-mode twin of `POST /v1/sources/probe`: nothing goes on the list
// until we have actually fetched from it and can say what came back. Same
// reason, too — g0v.social's tags are `auth_required` forever, and a subscribe
// button offered on faith would hand someone a row that stays empty and looks
// like xrend is broken.
//
// One difference, in the honest direction: `usable` here counts what would pass
// the import policy (heat included), not merely what parsed. The server's probe
// counts parsed notes because it runs before a category exists; the phone knows
// the category the person picked, so it can say exactly how many would land.

import {
  formatSource,
  prepareRemoteNote,
  readSoftware,
  readSource,
  sourceId,
  type FetchLike,
  type PostCategory,
  type SourceProbeResponse,
  type SourceRead,
  type SourceRef,
} from '@repo/core';

export interface DeviceProbe {
  response: SourceProbeResponse;
  /** Kept so confirming can import from this read instead of asking again. */
  read: SourceRead;
}

export async function probeOnDevice(
  ref: SourceRef,
  category: PostCategory,
  { fetch, now = Date.now() }: { fetch?: FetchLike; now?: number } = {},
): Promise<DeviceProbe> {
  const [read, software] = await Promise.all([
    readSource(ref, { fetch }),
    readSoftware(ref.host, { fetch }),
  ]);

  const usable = read.ok
    ? read.notes.filter((note) => prepareRemoteNote(note, category, { now }).ok).length
    : 0;

  return {
    read,
    response: {
      source: ref,
      id: sourceId(ref),
      label: formatSource(ref),
      readable: read.ok,
      problem: read.ok ? null : read.problem,
      software,
      usable,
      sampled: read.ok ? read.sampled : 0,
      checkedAt: now,
    },
  };
}
