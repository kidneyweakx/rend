// The moderation path for a post this phone fetched itself.
//
// Such a post has no row on xrend's server, so there is nothing to report and a
// server-side block would not stop the phone from fetching the author again.
// What does stop it is an author avoid rule: local, device-wide across every
// cup, and a hard filter the ranker never relaxes (§7.3). App Review 1.2 wants
// a way to stop seeing someone reachable from the content itself — this is it.

import { readAvoidRulesSync, writeAvoidRulesSync, type SyncKeyValueStore } from '../cups/store';

export function avoidAuthorSync(
  store: SyncKeyValueStore,
  profileKey: string,
  authorId: string,
  now: number = Date.now(),
): void {
  const rules = readAvoidRulesSync(store, profileKey);
  if (rules.some((rule) => rule.kind === 'author' && rule.target === authorId)) return;
  const id = `avoid_${now.toString(36)}_${Math.floor(Math.random() * 0xffffff).toString(36)}`;
  writeAvoidRulesSync(store, profileKey, [
    ...rules,
    { id, kind: 'author', target: authorId, createdAt: now },
  ]);
}
