// The drink's colours — every one of them derived from the theme.
//
// Rule 4 says no hex outside ThemeContext, and it is also the nicer design:
// the tea *is* the accent. 奶茶 in the milk theme, 抹茶拿鐵 in matcha, 芋頭
// in taro, 蝶豆花 in cloud, and whatever the person picked if they picked
// their own. Switching theme re-brews the cup instead of leaving a brown PNG
// sitting in a green app.
//
// Everything else is mixed from tokens that already exist: pearls are the
// text colour pulled towards the tea, ice is the card surface made glassy, the
// brown-sugar streaks come from the warning amber, and the capybara is amber
// and ink, which is roughly what a capybara is.

import type { PostCategory } from '@repo/core';
import { mix, withAlpha } from '../../../constants/color';
import type { ThemePalette } from '../../../context/ThemeContext';

export interface TeaPalette {
  halo: string;
  sparkle: string;
  counter: string;
  counterEdge: string;
  shadow: string;

  cupFill: string;
  cupStroke: string;
  cupSheen: string;
  lidFilm: string;
  lidPrint: string;
  lidRim: string;
  straw: string;
  strawStripe: string;

  tea: string;
  teaDeep: string;
  milk: string;
  syrup: string;
  ice: string;
  iceEdge: string;

  pearl: string;
  pearlShine: string;
  pudding: string;
  puddingTop: string;
  jelly: string;
  jellyEdge: string;

  capyFur: string;
  capyFurDeep: string;
  capyInk: string;
  yuzu: string;
  yuzuLeaf: string;

  leader: string;
}

/** A tea brewed from one tint. `tint` defaults to the accent. */
export function teaPalette(theme: ThemePalette, isDark: boolean, tint: string = theme.accent): TeaPalette {
  const card = theme.background.secondary;
  const ink = theme.text.primary;
  const amber = theme.status.warning;

  return {
    halo: withAlpha(tint, isDark ? 0.14 : 0.18),
    sparkle: withAlpha(tint, 0.55),
    counter: theme.background.tertiary,
    counterEdge: withAlpha(ink, isDark ? 0.14 : 0.08),
    shadow: withAlpha(ink, isDark ? 0.3 : 0.1),

    cupFill: withAlpha(card, isDark ? 0.06 : 0.4),
    cupStroke: mix(theme.text.tertiary, tint, 0.35),
    cupSheen: withAlpha(isDark ? ink : card, isDark ? 0.18 : 0.75),
    lidFilm: mix(card, tint, isDark ? 0.35 : 0.18),
    lidPrint: withAlpha(mix(tint, ink, 0.25), 0.55),
    lidRim: mix(theme.text.tertiary, tint, 0.25),
    straw: mix(theme.status.error, card, isDark ? 0.15 : 0.3),
    strawStripe: withAlpha(card, 0.55),

    tea: mix(tint, card, isDark ? 0.1 : 0.22),
    teaDeep: mix(tint, ink, isDark ? 0.12 : 0.28),
    milk: withAlpha(mix(isDark ? ink : card, tint, 0.1), isDark ? 0.3 : 0.6),
    // Brown sugar is darker than the tea in both modes, so dark mode mixes
    // from the page, not from the (light) ink.
    syrup: withAlpha(mix(isDark ? theme.background.primary : ink, amber, 0.4), isDark ? 0.62 : 0.5),
    ice: withAlpha(isDark ? ink : card, isDark ? 0.16 : 0.55),
    iceEdge: withAlpha(isDark ? ink : card, isDark ? 0.45 : 0.95),

    pearl: mix(isDark ? theme.background.primary : ink, tint, 0.18),
    pearlShine: withAlpha(isDark ? ink : card, isDark ? 0.35 : 0.7),
    pudding: mix(amber, card, 0.35),
    puddingTop: mix(amber, ink, 0.4),
    jelly: withAlpha(mix(isDark ? ink : card, theme.status.success, 0.25), isDark ? 0.72 : 0.92),
    jellyEdge: mix(theme.status.success, ink, 0.1),

    capyFur: mix(amber, isDark ? card : ink, isDark ? 0.25 : 0.42),
    capyFurDeep: mix(amber, isDark ? card : ink, isDark ? 0.4 : 0.58),
    capyInk: isDark ? theme.background.primary : ink,
    yuzu: mix(amber, theme.status.error, 0.15),
    yuzuLeaf: theme.status.success,

    leader: withAlpha(theme.text.tertiary, 0.6),
  };
}

/**
 * A menu item's tea, by the category a person declared for it. Chosen so the
 * four read as four different drinks at a glance — but the category name is
 * always printed next to it, never carried by colour alone (spec §17).
 */
export function categoryTint(theme: ThemePalette, category: PostCategory): string {
  switch (category) {
    case 'food_treaty':
      return mix(theme.status.warning, theme.text.primary, 0.2); // 黑糖
    case 'cat_calories':
      return mix(theme.accent, theme.status.warning, 0.45); // 焦糖
    case 'soft_daily':
      return theme.status.success; // 抹茶
    case 'useless_fact':
      return mix(theme.status.info, theme.status.error, 0.35); // 蝶豆花
  }
}
