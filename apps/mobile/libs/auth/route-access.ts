// Which top-level screens exist, for a given signed-in / guest state.
//
// Extracted from `app/_layout.tsx` so the one property that matters can be
// asserted rather than reasoned about: **a screen with no guard is a candidate
// initial route.** `<Stack.Protected>` does not hide a screen, it removes it
// from the navigator — so on a fresh install, where almost everything is
// guarded out, whatever is left and declared first is what the app opens onto.
//
// That is not hypothetical. `source/discover` was left unguarded so guests
// could browse the server directory, and the result was that a first launch
// opened straight onto a list of Mastodon instances instead of the sign-in
// screen. The rule it violated is the one below: nothing outranks sign-in
// before somebody has either signed in or chosen 「先看看」.

export interface RouteAccess {
  /** The app itself. */
  tabs: boolean;
  compose: boolean;
  /** 站台目錄 and one source's posts. Public content, but reached from a tab. */
  browseSources: boolean;
  /**
   * Adding a source. Open to a guest since sources can live on the device
   * (`libs/fediverse`): the list is this phone's, not an account's. Registering
   * one with the server still needs an account, and the add screen only offers
   * that option to someone signed in.
   */
  addSource: boolean;
  signIn: boolean;
}

export function routeAccess({
  signedIn,
  guest,
}: {
  signedIn: boolean;
  guest: boolean;
}): RouteAccess {
  const inside = signedIn || guest;
  return {
    tabs: inside,
    compose: signedIn,
    // Same gate as the tabs, not `signedIn`: these are public, and a guest gets
    // to them from the 訂閱 tab. Not ungated, for the reason at the top.
    browseSources: inside,
    addSource: inside,
    signIn: !signedIn,
  };
}

/** Everything reachable right now. Empty is impossible; see the test. */
export function reachableRoutes(state: { signedIn: boolean; guest: boolean }): string[] {
  const access = routeAccess(state);
  return Object.entries(access)
    .filter(([, allowed]) => allowed)
    .map(([name]) => name);
}
