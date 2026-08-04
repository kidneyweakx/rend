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
} as const;

/** Instance `xrend.cache` — regenerable. Settings → 清掉快取 wipes exactly this. */
export const CACHE_KEYS = {
  feed: 'feed.page1.v1',
  draft: 'compose.draft.v1',
  draftCategory: 'compose.draft.category.v1',
  draftTopics: 'compose.draft.topics.v1',
} as const;
