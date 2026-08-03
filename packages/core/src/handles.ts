// Anonymous handles. xrend has no profiles, no follower counts and no real
// names — an account is a device and a soft nickname.
//
// Derived deterministically from the user id so the same account always renders
// the same handle everywhere, without a lookup.

const ADJECTIVES = [
  '軟爛的',
  '躺平的',
  '沒差的',
  '隨便的',
  '融化的',
  '飄過的',
  '慢慢的',
  '半睡的',
  '溫溫的',
  '鬆鬆的',
  '無所謂的',
  '剛睡醒的',
] as const;

const CREATURES = [
  '水豚',
  '柴犬',
  '橘貓',
  '海獺',
  '珍珠',
  '茄子',
  '滷蛋',
  '蛋餅',
  '雲朵',
  '棉花糖',
  '布丁',
  '麻糬',
] as const;

/** FNV-1a — small, stable across JS engines, and good enough to pick a word. */
function hash(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * `handleFor('u_9f3a…')` → `軟爛的水豚#3a1f`.
 *
 * The suffix comes from the same hash, so two 軟爛的水豚 are still tellable apart
 * without exposing the raw id.
 */
export function handleFor(userId: string): string {
  const h = hash(userId);
  const adjective = ADJECTIVES[h % ADJECTIVES.length] ?? ADJECTIVES[0];
  const creature = CREATURES[(h >>> 8) % CREATURES.length] ?? CREATURES[0];
  const suffix = (h >>> 16).toString(16).padStart(4, '0').slice(-4);
  return `${adjective}${creature}#${suffix}`;
}
