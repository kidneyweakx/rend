// §6.3: 「foreground、background notification 與 pull-to-refresh 共用每個
// profile 的 single-flight sync」.
//
// `createCandidateSync()` is single-flight per coordinator, and a coordinator
// belongs to whoever made it — the feed hook makes one per (profile, cup,
// recipe), and a background wake has no feed hook to borrow one from. Two
// coordinators for the same profile would each read the same cursors, send two
// requests, and race to commit.
//
// This wraps any coordinator so its `sync()` joins a flight already running for
// the same profile, from whichever coordinator started it. Kept as a wrapper
// rather than folded into `candidate-sync.ts` so that file's own guarantees
// (generation, profile, commit-in-one-transaction) stay exactly as they are.

import type {
  CandidateSyncCoordinator,
  CandidateSyncResult,
} from "./candidate-sync";

const flights = new Map<string, Promise<CandidateSyncResult>>();

export function shareProfileFlight(
  profileKey: string,
  coordinator: CandidateSyncCoordinator,
): CandidateSyncCoordinator {
  return {
    sync(options) {
      const running = flights.get(profileKey);
      if (running) return running;
      const flight = coordinator.sync(options).finally(() => {
        if (flights.get(profileKey) === flight) flights.delete(profileKey);
      });
      flights.set(profileKey, flight);
      return flight;
    },
    invalidate: () => coordinator.invalidate(),
    setProfileKey: (next) => coordinator.setProfileKey(next),
  };
}

/** Is a sync for this profile in the air right now? For tests and diagnostics. */
export function isProfileSyncInFlight(profileKey: string): boolean {
  return flights.has(profileKey);
}
