// The only four things xrend carries. There is no "news", no "discussion", no
// "trending" — the taxonomy itself is the moderation policy.

export const POST_CATEGORIES = ['cat_calories', 'food_treaty', 'useless_fact', 'soft_daily'] as const;

export type PostCategory = (typeof POST_CATEGORIES)[number];

export const CATEGORY_EMOJI: Record<PostCategory, string> = {
  cat_calories: '🐈',
  food_treaty: '🍢',
  useless_fact: '🫧',
  soft_daily: '🛋️',
};

export function isPostCategory(value: unknown): value is PostCategory {
  return typeof value === 'string' && (POST_CATEGORIES as readonly string[]).includes(value);
}

/**
 * 宵夜模式: after 23:00 the feed only serves 食物和平條約. Everything else waits
 * until morning — including your very reasonable take.
 */
export const NIGHT_SNACK_CATEGORIES: readonly PostCategory[] = ['food_treaty'];

export function allowedCategoriesAt(nightSnack: boolean): readonly PostCategory[] {
  return nightSnack ? NIGHT_SNACK_CATEGORIES : POST_CATEGORIES;
}
