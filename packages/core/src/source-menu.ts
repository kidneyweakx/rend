// 聯邦飲料單 — a reader's "discover" page, written as a drink shop's menu.
//
// Every RSS reader worth using ships a catalogue: a shelf of feeds somebody
// already checked, grouped by what they are about, so a new reader is not
// handed an empty text box and asked to know URLs. The fediverse needs that
// more than the web did — a source is a host *and* a tag or a handle, and which
// combinations answer an anonymous reader is not something anyone can guess
// (g0v.social refuses every hashtag read; matters.town has no Mastodon API).
//
// This is that catalogue, Taiwan first, in the same vocabulary as the cups:
//
//   分店 (branch)   an instance. Declares, by hand, which doors it opens to a
//                   reader without an account.
//   品項 (item)     one tag or one account at one branch, with the category a
//                   person declared for it — never inferred (CLAUDE.md, 匯入規則 3).
//   套餐 (bundle)   a few items that make sense together, ordered in one go.
//
// Three rules, same as every other list in xrend:
//
// 1. **Editorial, not a chart.** The order is the order written here. There is
//    no "popular" shelf and there never will be — ranking other people's rooms
//    by volume is how a menu turns into a trending list.
// 2. **The menu is a claim that was true when it was written, not a promise.**
//    Every tag here was read anonymously on 2026-09-27 and had recent public,
//    non-sensitive posts. Ordering an item still probes it first (試喝), and
//    the probe's answer is what the screen shows — a stale line on the menu
//    becomes an honest "讀不到", never a subscription that stays empty.
// 3. **People are only here when somebody chose to be.** Named accounts are
//    the operator's own presets. Everyone else is found through a branch's own
//    public directory, which on Mastodon lists only accounts that opted into
//    being discoverable (`readBranchDirectory` in `fediverse/directory.ts`).
//
// Deliberately soft: food, cats, walks, plants, reading. `#台灣` has the volume
// and is almost entirely party politics — the exact feed xrend exists to not be.

import type { PostCategory } from './categories';
import { checkActorSource, checkTagSource, sourceId, type SourceRef } from './sources';

export type MenuRegion = 'tw' | 'world';

export interface MenuBranch {
  host: string;
  region: MenuRegion;
  /**
   * What the branch lets a reader without an account do, checked by hand.
   * Only ever used to decide which *doors to offer* on a branch page; the
   * probe still decides whether a door actually opens.
   */
  reads: {
    /** Mastodon hashtag timelines (`/api/v1/timelines/tag`). */
    tags: boolean;
    /** Mastodon's opt-in profile directory (`/api/v1/directory`). */
    directory: boolean;
  };
}

/**
 * Branches, Taiwan first. Notes are the reason each flag is what it is:
 *
 * - `social.slat.org` — 軟體自由協會. Tags open, and the busiest Chinese tag
 *   timelines we found: the instance relays a lot of the Taiwanese fediverse.
 * - `klog.tw` — tags open, music/film/daily-life leaning.
 * - `g0v.social` — the largest Taiwanese instance. Hashtag reads answer 422 to
 *   anonymous readers, always; its opt-in directory and every outbox are open,
 *   so people are the way in.
 * - `taiwan.wtf` — tags open but thin in Chinese; directory open.
 * - `matters.town` — an ActivityPub gateway with no Mastodon API at all, and it
 *   rate-limits hard. Actors only, kept short.
 * - `mistyreverie.org` — Misskey. No Mastodon API; actors work.
 */
export const MENU_BRANCHES: readonly MenuBranch[] = [
  { host: 'social.slat.org', region: 'tw', reads: { tags: true, directory: true } },
  { host: 'klog.tw', region: 'tw', reads: { tags: true, directory: true } },
  { host: 'g0v.social', region: 'tw', reads: { tags: false, directory: true } },
  { host: 'taiwan.wtf', region: 'tw', reads: { tags: true, directory: true } },
  { host: 'matters.town', region: 'tw', reads: { tags: false, directory: false } },
  { host: 'mistyreverie.org', region: 'tw', reads: { tags: false, directory: false } },
  { host: 'mastodon.social', region: 'world', reads: { tags: true, directory: true } },
  { host: 'mstdn.jp', region: 'world', reads: { tags: true, directory: true } },
];

export const MENU_SHELVES = ['cat', 'food', 'stroll', 'daily', 'people', 'world'] as const;
export type MenuShelf = (typeof MENU_SHELVES)[number];

export interface MenuItem {
  /** Stable; bundles and the app refer to items by it. */
  id: string;
  shelf: MenuShelf;
  source: SourceRef;
  category: PostCategory;
}

function tag(id: string, shelf: MenuShelf, host: string, name: string, category: PostCategory): MenuItem {
  return { id, shelf, category, source: { kind: 'tag', host, tag: name } };
}

function actor(id: string, shelf: MenuShelf, handle: string, category: PostCategory): MenuItem {
  const [user = '', host = ''] = handle.replace(/^@/, '').split('@');
  return { id, shelf, category, source: { kind: 'actor', host, user } };
}

export const MENU_ITEMS: readonly MenuItem[] = [
  // 貓狗 — cat_calories.
  tag('slat-cat', 'cat', 'social.slat.org', '貓', 'cat_calories'),
  tag('klog-cat', 'cat', 'klog.tw', '貓', 'cat_calories'),
  tag('slat-dog', 'cat', 'social.slat.org', '狗', 'cat_calories'),
  tag('klog-dog', 'cat', 'klog.tw', '狗', 'cat_calories'),

  // 吃 — food_treaty. These are also the only shelf open after 23:00.
  tag('slat-food', 'food', 'social.slat.org', '美食', 'food_treaty'),
  tag('klog-food', 'food', 'klog.tw', '美食', 'food_treaty'),
  tag('slat-breakfast', 'food', 'social.slat.org', '早餐', 'food_treaty'),
  tag('slat-dessert', 'food', 'social.slat.org', '甜點', 'food_treaty'),
  tag('slat-bread', 'food', 'social.slat.org', '麵包', 'food_treaty'),
  tag('slat-coffee', 'food', 'social.slat.org', '咖啡', 'food_treaty'),
  tag('slat-tea', 'food', 'social.slat.org', '茶', 'food_treaty'),
  tag('slat-cooking', 'food', 'social.slat.org', '料理', 'food_treaty'),
  tag('slat-nightmarket', 'food', 'social.slat.org', '夜市', 'food_treaty'),
  tag('slat-latenight', 'food', 'social.slat.org', '宵夜', 'food_treaty'),
  tag('klog-bubbletea', 'food', 'klog.tw', '手搖飲', 'food_treaty'),

  // 散步 — outside, slowly.
  tag('slat-stroll', 'stroll', 'social.slat.org', '散步', 'soft_daily'),
  tag('klog-stroll', 'stroll', 'klog.tw', '散步', 'soft_daily'),
  tag('slat-flower', 'stroll', 'social.slat.org', '花', 'soft_daily'),
  tag('slat-plant', 'stroll', 'social.slat.org', '植物', 'soft_daily'),
  tag('slat-bird', 'stroll', 'social.slat.org', '鳥', 'soft_daily'),
  tag('slat-sky', 'stroll', 'social.slat.org', '天空', 'soft_daily'),
  tag('slat-hiking', 'stroll', 'social.slat.org', '登山', 'soft_daily'),

  // 日常 — indoors, also slowly.
  tag('klog-daily', 'daily', 'klog.tw', '日常', 'soft_daily'),
  tag('slat-daily', 'daily', 'social.slat.org', '日常', 'soft_daily'),
  tag('slat-reading', 'daily', 'social.slat.org', '閱讀', 'soft_daily'),
  tag('slat-craft', 'daily', 'social.slat.org', '手作', 'soft_daily'),
  tag('klog-photo', 'daily', 'klog.tw', '攝影', 'soft_daily'),

  // 人物 — the operator's own presets, nobody picked out of a crowd.
  actor('hi176', 'people', '@hi176@matters.town', 'soft_daily'),
  actor('mashbean', 'people', '@mashbean@matters.town', 'soft_daily'),
  actor('slat', 'people', '@slat@social.slat.org', 'useless_fact'),
  actor('toy-people', 'people', '@toy_people@mistyreverie.org', 'useless_fact'),

  // 國外分店 — calm tags elsewhere. The cooler only reads Chinese, so these
  // arrive mostly uncooled-but-calm; see CLAUDE.md 已知限制.
  tag('world-caturday', 'world', 'mastodon.social', 'caturday', 'cat_calories'),
  tag('jp-neko', 'world', 'mstdn.jp', '猫', 'cat_calories'),
  tag('world-slowliving', 'world', 'mastodon.social', 'slowliving', 'soft_daily'),
  tag('world-uselessfacts', 'world', 'mastodon.social', 'uselessfacts', 'useless_fact'),
];

export interface MenuBundle {
  id: string;
  /** Item ids, in the order they are ordered. */
  items: readonly string[];
}

/**
 * 套餐. Small on purpose: every item is a source this phone will poll, and a
 * bundle that adds twelve at once is a battery decision nobody made.
 */
export const MENU_BUNDLES: readonly MenuBundle[] = [
  { id: 'cat_lover', items: ['slat-cat', 'klog-cat', 'slat-dog'] },
  { id: 'full_belly', items: ['slat-food', 'slat-breakfast', 'slat-dessert', 'slat-bread'] },
  { id: 'slow_walk', items: ['slat-stroll', 'slat-flower', 'slat-plant', 'slat-bird'] },
  { id: 'lazy_day', items: ['klog-daily', 'slat-reading', 'slat-craft'] },
];

export function menuItem(id: string): MenuItem | undefined {
  return MENU_ITEMS.find((item) => item.id === id);
}

export function menuItemsOn(shelf: MenuShelf): MenuItem[] {
  return MENU_ITEMS.filter((item) => item.shelf === shelf);
}

export function menuBranch(host: string): MenuBranch | undefined {
  return MENU_BRANCHES.find((branch) => branch.host === host.toLowerCase());
}

/** Items served at one branch, in menu order. */
export function menuItemsAt(host: string): MenuItem[] {
  const wanted = host.toLowerCase();
  return MENU_ITEMS.filter((item) => item.source.host === wanted);
}

export function bundleItems(bundle: MenuBundle): MenuItem[] {
  return bundle.items.flatMap((id) => {
    const item = menuItem(id);
    return item ? [item] : [];
  });
}

/** The menu line for a source someone typed, when there is one. */
export function menuItemFor(source: SourceRef): MenuItem | undefined {
  const id = sourceId(source);
  return MENU_ITEMS.find((item) => sourceId(item.source) === id);
}

/**
 * Every item must pass the same validation a typed source does — including the
 * zero-tolerance heat check on tag names. Exported for the test that keeps the
 * menu from ever listing something the add screen would refuse.
 */
export function menuItemProblems(): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const sources = new Set<string>();
  for (const item of MENU_ITEMS) {
    if (ids.has(item.id)) problems.push(`duplicate id ${item.id}`);
    ids.add(item.id);
    const key = sourceId(item.source);
    if (sources.has(key)) problems.push(`duplicate source ${key}`);
    sources.add(key);
    const checked =
      item.source.kind === 'tag'
        ? checkTagSource(item.source.host, item.source.tag)
        : checkActorSource(`@${item.source.user}@${item.source.host}`);
    if (!checked.ok) problems.push(`${item.id}: ${checked.reason}`);
    if (!menuBranch(item.source.host)) problems.push(`${item.id}: unknown branch`);
    const branch = menuBranch(item.source.host);
    if (branch && item.source.kind === 'tag' && !branch.reads.tags) {
      problems.push(`${item.id}: branch does not serve tags`);
    }
  }
  for (const bundle of MENU_BUNDLES) {
    for (const id of bundle.items) if (!ids.has(id)) problems.push(`${bundle.id}: unknown item ${id}`);
  }
  return problems;
}
