import type { TFunction } from './i18n';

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
