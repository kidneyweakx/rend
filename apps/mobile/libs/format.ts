import type { TFunction } from './i18n';
import type { LanguageId } from './i18n/engine';

/**
 * A calendar date in the app's language — for expiry and reset dates, not post
 * times. Pass `timeZone` when the date belongs to one: the AI quota month is
 * Taipei's, and its reset reads as the 1st there wherever the phone is.
 */
export function formatDate(at: number, language: LanguageId, timeZone?: string): string {
  return new Date(at).toLocaleDateString(
    language === 'zh-Hant' ? 'zh-TW' : 'en-US',
    timeZone ? { timeZone } : undefined
  );
}

/** Relative time, coarse on purpose — xrend has no reason to be precise about it. */
export function relativeTime(t: TFunction, createdAt: number, now: number = Date.now()): string {
  const elapsed = Math.max(0, now - createdAt);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return t('post.justNow');
  if (minutes < 60) return t('post.minutesAgo', { count: minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('post.hoursAgo', { count: hours });

  return t('post.daysAgo', { count: Math.floor(hours / 24) });
}
