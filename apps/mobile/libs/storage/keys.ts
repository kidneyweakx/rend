// Every MMKV key in the app, in one place, so nothing gets written under a
// stringly-typed key that only exists at one call site.

/** Instance `xrend.prefs` — the account and the user's choices. Never auto-cleared. */
export const PREF_KEYS = {
  session: 'session.v1',
  /**
   * 「先看看」 — browsing without an account. Separate from `session` because it
   * is the absence of one: storing it as a fake session would put a value in
   * front of every `readSessionSync()` caller that has to be checked for not
   * being real, which is how a guest ends up posting.
   */
  guest: 'session.guest.v1',
  /** A visible, one-time guest → account cup merge prompt. */
  guestMergePending: 'cups.guestMerge.pending.v1',
  themeId: 'theme.id',
  themeMode: 'theme.mode',
  customAccent: 'theme.customAccent',
  recentAccents: 'theme.recentAccents',
  tintIntensity: 'theme.tintIntensity',
  increaseContrast: 'theme.increaseContrast',
  language: 'i18n.language',
  showOriginals: 'reader.showOriginals',
  /** 水豚指數 — minutes of scrolling before the capybara turns up. */
  capybaraIndex: 'grind.capybaraIndex',
  /**
   * 暴力模式. The server is the authority — it decides what actually gets
   * served — but the flag is mirrored here so the red theme is on the first
   * frame rather than after a round trip.
   */
  violentMode: 'violent.enabled',
  onboarded: 'onboarding.done.v1',
  /**
   * The guest's `localProfileKey` seed (§6.1).
   *
   * A random id that only ever exists on this device, generated on first use.
   * It lives in `prefs` rather than `cache` because clearing the cache would
   * otherwise hand the same person a new namespace and lose the cups they made
   * before signing up — and 「先看看」 is a real entrance, not a preview.
   *
   * Not an identity and never sent anywhere: it exists so guest rows can be
   * kept apart from an account's, and so §6.1.1 has a namespace to move *from*.
   */
  installId: 'profile.installId.v1',
} as const;

/** Instance `xrend.cache` — regenerable. Settings → 清掉快取 wipes exactly this. */
export const CACHE_KEYS = {
  /** The server's last `mode` and when it said it — see `libs/feed/server-mode.ts`. */
  serverMode: 'feed.serverMode.v1',
  draft: 'compose.draft.v1',
  draftCategory: 'compose.draft.category.v1',
  draftTopics: 'compose.draft.topics.v1',
  /**
   * The last `GET /v1/subscription` answer, tagged with the account it was
   * for — or `state: null` when the instance 404'd (sells nothing). Only a
   * snapshot for the first frame; the server is asked again on every visit.
   */
  subscription: 'subscription.state.v1',
  /**
   * This month's AI quota as the server last reported it, tagged with the
   * account, or `quota: null` when the instance has no AI softening. Lets the
   * compose screen draw 「用 AI 再軟一次」 on its first frame.
   */
  aiQuota: 'subscription.aiQuota.v1',
} as const;

/**
 * Instance `xrend.viewport` — one key per (profile, cup), holding that cup's
 * current screenful (§13.1).
 *
 * Computed rather than enumerated, because the key set is open: it grows with
 * the profiles this device has seen and the cups in each. The prefix is what
 * makes 「重置我的演算法」 and account deletion able to drop exactly one
 * profile's viewports without touching another profile's.
 */
export const VIEWPORT_KEY_PREFIX = 'viewport.v1.';

/**
 * `viewport.v1.<profileKey>|<cupId>`.
 *
 * `|` separates because neither part can contain one: a profile key is
 * `account:u_<uuid>` or `guest:<hex>`, and cup ids are minted on this device.
 */
export function viewportKey(profileKey: string, cupId: string): string {
  return `${viewportProfilePrefix(profileKey)}${cupId}`;
}

/** Every viewport key for one profile starts with this. */
export function viewportProfilePrefix(profileKey: string): string {
  return `${VIEWPORT_KEY_PREFIX}${profileKey}|`;
}
