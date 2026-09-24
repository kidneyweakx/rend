// The one place the RevenueCat public key is read.
//
// It is RevenueCat's *public* app-specific SDK key (`appl_…`), which is meant to
// ship inside the app — `EXPO_PUBLIC_*` is inlined into the bundle verbatim.
// The REST secret that decides entitlements lives only on the Worker
// (`REVENUECAT_SECRET_KEY`); nothing the app holds can grant anything.
//
// iOS only: Android is deferred (spec §0 non-goals), and a Play key would be a
// different variable when it is not.
//
// Absent ⇒ the purchase UI is not drawn. Status and quota still are — they are
// the server's, not the store's.

import { Platform } from 'react-native';

export function revenueCatApiKey(): string | null {
  if (Platform.OS !== 'ios') return null;
  // Written out in full: Expo only inlines `process.env.EXPO_PUBLIC_X` when it
  // is accessed statically like this.
  const key = process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY?.trim();
  return key ? key : null;
}
