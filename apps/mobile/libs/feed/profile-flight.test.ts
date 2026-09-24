// §6.3: foreground, background wake and pull-to-refresh share one sync per
// profile — even when each made its own coordinator.

import { describe, expect, test } from "bun:test";
import type {
  CandidateSyncCoordinator,
  CandidateSyncResult,
} from "./candidate-sync";
import { isProfileSyncInFlight, shareProfileFlight } from "./profile-flight";

const A = "account:u_a";
const B = "account:u_b";

function deferredCoordinator() {
  const state = { calls: 0, resolve: (_result: CandidateSyncResult) => undefined as void };
  const coordinator: CandidateSyncCoordinator = {
    sync() {
      state.calls += 1;
      return new Promise<CandidateSyncResult>((resolve) => {
        state.resolve = resolve;
      });
    },
    invalidate() {},
    setProfileKey() {},
  };
  return { coordinator, state };
}

const SKIPPED: CandidateSyncResult = {
  status: "skipped",
  data: null,
  reason: "inventory_sufficient",
};

describe("shareProfileFlight", () => {
  test("a wake joins the feed's flight for the same profile instead of sending a second request", async () => {
    const feed = deferredCoordinator();
    const wake = deferredCoordinator();
    const fromFeed = shareProfileFlight(A, feed.coordinator).sync({ force: true });
    const fromWake = shareProfileFlight(A, wake.coordinator).sync({ requirePolicySync: true });

    expect(feed.state.calls).toBe(1);
    expect(wake.state.calls).toBe(0);
    expect(isProfileSyncInFlight(A)).toBe(true);

    feed.state.resolve(SKIPPED);
    expect(await fromFeed).toBe(SKIPPED);
    expect(await fromWake).toBe(SKIPPED);
    expect(isProfileSyncInFlight(A)).toBe(false);
  });

  test("another profile is another flight", async () => {
    const a = deferredCoordinator();
    const b = deferredCoordinator();
    const first = shareProfileFlight(A, a.coordinator).sync();
    const second = shareProfileFlight(B, b.coordinator).sync();
    expect(a.state.calls).toBe(1);
    expect(b.state.calls).toBe(1);
    a.state.resolve(SKIPPED);
    b.state.resolve(SKIPPED);
    await Promise.all([first, second]);
  });

  test("a finished flight lets the next sync start fresh", async () => {
    const one = deferredCoordinator();
    const shared = shareProfileFlight(A, one.coordinator);
    const first = shared.sync();
    one.state.resolve(SKIPPED);
    await first;
    const second = shared.sync();
    expect(one.state.calls).toBe(2);
    one.state.resolve(SKIPPED);
    await second;
  });
});
