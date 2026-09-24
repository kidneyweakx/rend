// What a fresh install can reach.
//
// `<Stack.Protected>` removes a screen from the navigator rather than hiding
// it, so whatever survives the guards and is declared first is what the app
// opens onto. Leaving one screen ungated is therefore not a small permissive
// choice — it changes the first thing a new user sees. It did once: the server
// directory was ungated so guests could browse it, and a first launch opened
// onto a list of Mastodon instances instead of sign-in.

import { describe, expect, test } from 'bun:test';
import { reachableRoutes, routeAccess } from '../libs/auth/route-access';

const FRESH = { signedIn: false, guest: false };
const GUEST = { signedIn: false, guest: true };
const SIGNED_IN = { signedIn: true, guest: false };

describe('a fresh install', () => {
  test('can reach sign-in and nothing else', () => {
    // The assertion is the whole list, not `signIn === true`. Checking only the
    // one flag is what let an extra ungated screen slip in unnoticed.
    expect(reachableRoutes(FRESH)).toEqual(['signIn']);
  });

  test('cannot reach the server directory', () => {
    expect(routeAccess(FRESH).browseSources).toBe(false);
  });
});

describe('先看看 (guest)', () => {
  test('gets the app and the public source screens', () => {
    const access = routeAccess(GUEST);
    expect(access.tabs).toBe(true);
    // The 訂閱 tab lists the instance's own sources for a guest, so the screens
    // it links to have to exist or every row is a tap that does nothing.
    expect(access.browseSources).toBe(true);
  });

  test('cannot write', () => {
    expect(routeAccess(GUEST).compose).toBe(false);
  });

  test('can add a source that lives on this phone', () => {
    // A device source is this phone's list, not an account's; only handing
    // one to xrend needs a session, and the add screen decides that.
    expect(routeAccess(GUEST).addSource).toBe(true);
  });

  test('can still reach sign-in', () => {
    // Guest mode is not a dead end — the write buttons route here.
    expect(routeAccess(GUEST).signIn).toBe(true);
  });
});

describe('signed in', () => {
  test('reaches everything except sign-in', () => {
    expect(reachableRoutes(SIGNED_IN).sort()).toEqual(
      ['addSource', 'browseSources', 'compose', 'tabs'].sort()
    );
  });
});

describe('the invariant', () => {
  test('there is always somewhere to be', () => {
    // A state that reaches nothing is a blank app. Cheap to assert, and the
    // failure mode it guards against is total.
    for (const state of [FRESH, GUEST, SIGNED_IN]) {
      expect(reachableRoutes(state).length).toBeGreaterThan(0);
    }
  });
});
