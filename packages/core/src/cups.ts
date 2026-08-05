// 杯子與配方 — the whole of what a person declares about their own feed.
//
// Everything here stays on the device. §4.1 lists cup names, sweetness, ice,
// toppings and avoid targets among the fields the candidate API must never
// receive, so this module has no wire schema and nothing that produces one; it
// exists in `packages/core` for the same reason the softener does, which is that
// the app and its tests must agree on one definition rather than two.
//
// No user-facing strings live here either (CLAUDE.md rule 11) — even the default
// cup's name arrives as a parameter, so 「日常杯」 is a `t()` call at the app
// edge rather than a Chinese literal baked into the domain.
//
// The transitions return discriminated results instead of throwing, because
// every outcome is something a screen has to draw: a duplicate topping opens the
// existing ball, a sixth one starts the replace flow (§7.2), a third cup offers
// to manage the two that exist (§9.3), and an invalid draft leaves the active
// recipe exactly where it was (§8.5).

import * as v from 'valibot';

/**
 * §21.2-1. Two is not a doubt about multiple cups — the switcher ships on day
 * one — it is the smallest number that exercises the switcher, per-cup ranked
 * views and the shared reservoir. Raising it is editing this constant.
 */
export const MAX_CUPS = 2;
export const MAX_TOPPINGS_PER_CUP = 5;
export const CUP_NAME_MAX_GRAPHEMES = 12;
export const TOPPING_TARGET_MAX_GRAPHEMES = 64;
export const TOPPING_LABEL_MAX_GRAPHEMES = 24;

export const SWEETNESS_LEVELS = [0, 25, 50, 75, 100] as const;
export const ICE_LEVELS = ['extra', 'normal', 'less', 'none'] as const;
export const TOPPING_FORMAT_TARGETS = [
  'short_text',
  'long_text',
  'has_emoji',
] as const;

type GraphemeSegmenter = {
  segment(input: string): Iterable<unknown>;
};

type IntlWithSegmenter = typeof Intl & {
  Segmenter?: new (
    locales?: string | string[],
    options?: { granularity?: 'grapheme' | 'word' | 'sentence' },
  ) => GraphemeSegmenter;
};

/**
 * Count what a person sees as one character, rather than UTF-16 code units.
 *
 * The fallback is deliberately one-directional-safe: a code-point count is
 * always at least the grapheme count, so a name accepted without Segmenter is
 * also accepted by Segmenter. Runtime drift can only be stricter without it,
 * never looser.
 */
export function countGraphemes(value: string): number {
  const intl = Intl as IntlWithSegmenter;
  if (typeof intl.Segmenter === 'function') {
    const segmenter = new intl.Segmenter(undefined, {
      granularity: 'grapheme',
    });
    return Array.from(segmenter.segment(value)).length;
  }
  return Array.from(value).length;
}

/** Trim and fold display-like targets before comparing them. */
export function normalizeTarget(raw: string): string {
  return raw.trim().normalize('NFKC').toLowerCase();
}

function normalizeIdentity(raw: string): string {
  return raw.trim().normalize('NFKC');
}

export type SweetnessLevel = (typeof SWEETNESS_LEVELS)[number];
export type IceLevel = (typeof ICE_LEVELS)[number];
export type ToppingFormatTarget = (typeof TOPPING_FORMAT_TARGETS)[number];
export type ToppingKind = 'semantic' | 'person' | 'format';
export type ToppingStrength = 'light' | 'normal' | 'extra';
export type ToppingCreatedBy = 'user' | 'accepted_suggestion';
export type AvoidRuleKind = 'keyword' | 'semantic' | 'author' | 'source';

export const SweetnessLevelSchema = v.picklist(SWEETNESS_LEVELS);
export const IceLevelSchema = v.picklist(ICE_LEVELS);
export const ToppingKindSchema = v.picklist(['semantic', 'person', 'format']);
export const ToppingFormatTargetSchema = v.picklist(TOPPING_FORMAT_TARGETS);
export const ToppingStrengthSchema = v.picklist(['light', 'normal', 'extra']);
export const ToppingCreatedBySchema = v.picklist([
  'user',
  'accepted_suggestion',
]);
export const AvoidRuleKindSchema = v.picklist([
  'keyword',
  'semantic',
  'author',
  'source',
]);

const IdSchema = v.pipe(v.string(), v.trim(), v.minLength(1));

function graphemeBoundedString(min: number, max: number, message: string) {
  return v.pipe(
    v.string(),
    v.check((value) => countGraphemes(value) >= min, message),
    v.check((value) => countGraphemes(value) <= max, message),
  );
}

const CupNameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.check(
    (value) =>
      countGraphemes(value) >= 1 &&
      countGraphemes(value) <= CUP_NAME_MAX_GRAPHEMES,
    'cup_name_grapheme_limit',
  ),
);

const LabelSchema = v.pipe(
  v.string(),
  v.trim(),
  graphemeBoundedString(
    1,
    TOPPING_LABEL_MAX_GRAPHEMES,
    'topping_label_grapheme_limit',
  ),
);

const RawToppingSchema = v.object({
  id: IdSchema,
  kind: ToppingKindSchema,
  label: LabelSchema,
  strength: ToppingStrengthSchema,
  target: v.string(),
  createdBy: ToppingCreatedBySchema,
});
type RawTopping = v.InferOutput<typeof RawToppingSchema>;

function normalizeToppingTarget(kind: ToppingKind, target: string): string {
  if (kind === 'semantic') return normalizeTarget(target);
  if (kind === 'person') return normalizeIdentity(target);
  return target.trim();
}

function isValidToppingTarget(topping: RawTopping): boolean {
  const target = normalizeToppingTarget(topping.kind, topping.target);
  if (topping.kind === 'format') {
    return (TOPPING_FORMAT_TARGETS as readonly string[]).includes(target);
  }
  if (topping.kind === 'person') return target.length > 0;
  return (
    countGraphemes(target) >= 1 &&
    countGraphemes(target) <= TOPPING_TARGET_MAX_GRAPHEMES
  );
}

export const ToppingSchema = v.pipe(
  RawToppingSchema,
  v.transform((topping): RawTopping => ({
    ...topping,
    target: normalizeToppingTarget(topping.kind, topping.target),
  })),
  v.check(isValidToppingTarget, 'invalid_topping_target'),
);

const RawAvoidRuleSchema = v.object({
  id: IdSchema,
  kind: AvoidRuleKindSchema,
  target: v.string(),
  createdAt: v.pipe(v.number(), v.integer()),
});
type RawAvoidRule = v.InferOutput<typeof RawAvoidRuleSchema>;

function normalizeAvoidTarget(kind: AvoidRuleKind, target: string): string {
  return kind === 'keyword' || kind === 'semantic'
    ? normalizeTarget(target)
    : normalizeIdentity(target);
}

function isValidAvoidTarget(rule: RawAvoidRule): boolean {
  const target = normalizeAvoidTarget(rule.kind, rule.target);
  if (rule.kind === 'keyword' || rule.kind === 'semantic') {
    return (
      countGraphemes(target) >= 1 &&
      countGraphemes(target) <= TOPPING_TARGET_MAX_GRAPHEMES
    );
  }
  return target.length > 0;
}

export const AvoidRuleSchema = v.pipe(
  RawAvoidRuleSchema,
  v.transform((rule): RawAvoidRule => ({
    ...rule,
    target: normalizeAvoidTarget(rule.kind, rule.target),
  })),
  v.check(isValidAvoidTarget, 'invalid_avoid_target'),
);

export const InfoSubscriptionSchema = v.object({
  cupId: IdSchema,
  toppingId: IdSchema,
  osAlertEnabled: v.boolean(),
  createdAt: v.pipe(v.number(), v.integer()),
});

function toppingTargetKey(topping: Topping): string {
  if (topping.kind === 'semantic')
    return `${topping.kind}:${normalizeTarget(topping.target)}`;
  if (topping.kind === 'person')
    return `${topping.kind}:${normalizeIdentity(topping.target)}`;
  return `${topping.kind}:${topping.target}`;
}

function hasUniqueToppingTargets(toppings: readonly Topping[]): boolean {
  const keys = new Set<string>();
  for (const topping of toppings) {
    const key = toppingTargetKey(topping);
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

export const CupSchema = v.pipe(
  v.object({
    id: IdSchema,
    name: CupNameSchema,
    order: v.pipe(v.number(), v.integer(), v.minValue(0)),
    sweetness: SweetnessLevelSchema,
    ice: IceLevelSchema,
    toppings: v.pipe(v.array(ToppingSchema), v.maxLength(MAX_TOPPINGS_PER_CUP)),
    revision: v.pipe(v.number(), v.integer(), v.minValue(0)),
    createdAt: v.pipe(v.number(), v.integer()),
    updatedAt: v.pipe(v.number(), v.integer()),
  }),
  v.check(
    (cup) => hasUniqueToppingTargets(cup.toppings),
    'duplicate_topping_target',
  ),
);

function hasValidCupOrders(cups: readonly Cup[]): boolean {
  const orders = new Set<number>();
  const ids = new Set<string>();
  for (const cup of cups) {
    if (ids.has(cup.id) || orders.has(cup.order)) return false;
    ids.add(cup.id);
    orders.add(cup.order);
  }
  return Array.from({ length: cups.length }, (_, index) =>
    orders.has(index),
  ).every(Boolean);
}

export const CupsStateSchema = v.pipe(
  v.object({
    cups: v.pipe(v.array(CupSchema), v.minLength(1), v.maxLength(MAX_CUPS)),
    activeCupId: IdSchema,
  }),
  v.check((state) => hasValidCupOrders(state.cups), 'cup_order_not_contiguous'),
  v.check(
    (state) => state.cups.some((cup) => cup.id === state.activeCupId),
    'active_cup_not_found',
  ),
);

export const RecipeDraftSchema = v.pipe(
  v.object({
    sweetness: SweetnessLevelSchema,
    ice: IceLevelSchema,
    toppings: v.pipe(v.array(ToppingSchema), v.maxLength(MAX_TOPPINGS_PER_CUP)),
  }),
  v.check(
    (draft) => hasUniqueToppingTargets(draft.toppings),
    'duplicate_topping_target',
  ),
);

function canonicalizeTopping(topping: Topping): Topping {
  if (topping.kind === 'semantic')
    return { ...topping, target: normalizeTarget(topping.target) };
  if (topping.kind === 'person')
    return { ...topping, target: normalizeIdentity(topping.target) };
  return { ...topping };
}

function cloneCup(cup: Cup, toppings: readonly Topping[] = cup.toppings): Cup {
  return {
    ...cup,
    toppings: toppings.map((topping) => ({ ...topping })),
  };
}

function cloneState(state: CupsState): CupsState {
  return {
    activeCupId: state.activeCupId,
    cups: state.cups.map((cup) => cloneCup(cup)),
  };
}

export function createDefaultCup({
  id,
  name,
  now,
}: {
  id: string;
  name: string;
  now: number;
}): Cup {
  return {
    id,
    name: name.trim(),
    order: 0,
    sweetness: 50,
    ice: 'normal',
    toppings: [],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export type AddToppingResult =
  | { kind: 'added'; cup: Cup }
  | { kind: 'duplicate'; existingId: string }
  | { kind: 'replace_required'; toppings: Topping[] };

export function addTopping(cup: Cup, topping: Topping): AddToppingResult {
  const next = canonicalizeTopping(topping);
  const duplicate = cup.toppings.find(
    (existing) => toppingTargetKey(existing) === toppingTargetKey(next),
  );
  if (duplicate) return { kind: 'duplicate', existingId: duplicate.id };
  if (cup.toppings.length >= MAX_TOPPINGS_PER_CUP) {
    return {
      kind: 'replace_required',
      toppings: cup.toppings.map((item) => ({ ...item })),
    };
  }
  return { kind: 'added', cup: cloneCup(cup, [...cup.toppings, next]) };
}

export type ReplaceToppingResult =
  | { kind: 'replaced'; cup: Cup }
  | { kind: 'duplicate'; existingId: string }
  | { kind: 'not_found'; toppingId: string };

export function replaceTopping(
  cup: Cup,
  removeId: string,
  topping: Topping,
): ReplaceToppingResult {
  const index = cup.toppings.findIndex((existing) => existing.id === removeId);
  if (index < 0) return { kind: 'not_found', toppingId: removeId };

  const next = canonicalizeTopping(topping);
  const duplicate = cup.toppings.find(
    (existing) =>
      existing.id !== removeId &&
      toppingTargetKey(existing) === toppingTargetKey(next),
  );
  if (duplicate) return { kind: 'duplicate', existingId: duplicate.id };

  const toppings = cup.toppings.map((existing, currentIndex) =>
    currentIndex === index ? next : existing,
  );
  return { kind: 'replaced', cup: cloneCup(cup, toppings) };
}

export type RemoveToppingResult =
  { kind: 'removed'; cup: Cup } | { kind: 'not_found'; toppingId: string };

export function removeTopping(
  cup: Cup,
  toppingId: string,
): RemoveToppingResult {
  if (!cup.toppings.some((topping) => topping.id === toppingId)) {
    return { kind: 'not_found', toppingId };
  }
  return {
    kind: 'removed',
    cup: cloneCup(
      cup,
      cup.toppings.filter((topping) => topping.id !== toppingId),
    ),
  };
}

export type CupUpdateResult =
  { kind: 'updated'; cup: Cup } | { kind: 'not_found'; toppingId: string };

export function setToppingStrength(
  cup: Cup,
  toppingId: string,
  strength: ToppingStrength,
): CupUpdateResult {
  const topping = cup.toppings.find((item) => item.id === toppingId);
  if (!topping) return { kind: 'not_found', toppingId };
  return {
    kind: 'updated',
    cup: cloneCup(
      cup,
      cup.toppings.map((item) =>
        item.id === toppingId ? { ...item, strength } : item,
      ),
    ),
  };
}

export type ScalarCupUpdateResult = { kind: 'updated'; cup: Cup };

export function setSweetness(
  cup: Cup,
  sweetness: SweetnessLevel,
): ScalarCupUpdateResult {
  return { kind: 'updated', cup: cloneCup({ ...cup, sweetness }) };
}

export function setIce(cup: Cup, ice: IceLevel): ScalarCupUpdateResult {
  return { kind: 'updated', cup: cloneCup({ ...cup, ice }) };
}

export type RenameCupResult =
  { kind: 'renamed'; cup: Cup } | { kind: 'invalid_name' };

export function renameCup(cup: Cup, name: string): RenameCupResult {
  const trimmed = name.trim();
  if (
    countGraphemes(trimmed) < 1 ||
    countGraphemes(trimmed) > CUP_NAME_MAX_GRAPHEMES
  ) {
    return { kind: 'invalid_name' };
  }
  return { kind: 'renamed', cup: cloneCup({ ...cup, name: trimmed }) };
}

export type RecipeDraft = Pick<Cup, 'sweetness' | 'ice' | 'toppings'>;

export type ApplyRecipeResult =
  | { kind: 'applied'; cup: Cup }
  | { kind: 'invalid'; issues: readonly v.BaseIssue<unknown>[] };

/** The only transition that advances revision: a draft becoming active. */
export function applyRecipe(
  cup: Cup,
  draft: RecipeDraft,
  now: number,
): ApplyRecipeResult {
  const checked = v.safeParse(RecipeDraftSchema, draft);
  if (!checked.success) return { kind: 'invalid', issues: checked.issues };

  return {
    kind: 'applied',
    cup: cloneCup({
      ...cup,
      sweetness: checked.output.sweetness,
      ice: checked.output.ice,
      toppings: checked.output.toppings.map(canonicalizeTopping),
      revision: cup.revision + 1,
      updatedAt: now,
    }),
  };
}

export type CreateCupInput = { id: string; name: string; now: number };

export type AddCupResult =
  | { kind: 'added'; state: CupsState; cup: Cup }
  | { kind: 'limit_reached'; cups: Cup[] }
  | { kind: 'invalid'; issues: readonly v.BaseIssue<unknown>[] };

export function addCup(state: CupsState, input: CreateCupInput): AddCupResult {
  if (state.cups.length >= MAX_CUPS) {
    return {
      kind: 'limit_reached',
      cups: state.cups.map((cup) => cloneCup(cup)),
    };
  }

  const newCup = { ...createDefaultCup(input), order: state.cups.length };
  const checked = v.safeParse(CupSchema, newCup);
  if (!checked.success) return { kind: 'invalid', issues: checked.issues };

  const cups = [
    ...state.cups.map((cup) => cloneCup(cup)),
    cloneCup(checked.output),
  ];
  return {
    kind: 'added',
    state: { cups, activeCupId: state.activeCupId },
    cup: cloneCup(checked.output),
  };
}

export type RemoveCupResult =
  | { kind: 'removed'; state: CupsState }
  | { kind: 'last_cup'; state: CupsState }
  | { kind: 'not_found'; cupId: string };

export function removeCup(state: CupsState, cupId: string): RemoveCupResult {
  const ordered = [...state.cups].sort((a, b) => a.order - b.order);
  const removeIndex = ordered.findIndex((cup) => cup.id === cupId);
  if (removeIndex < 0) return { kind: 'not_found', cupId };
  if (ordered.length === 1)
    return { kind: 'last_cup', state: cloneState(state) };

  const remaining = ordered
    .filter((cup) => cup.id !== cupId)
    .map((cup, order) => ({ ...cup, order }));
  const nextActive =
    state.activeCupId === cupId
      ? (remaining[Math.min(removeIndex, remaining.length - 1)]?.id ??
        remaining[0]!.id)
      : state.activeCupId;
  return {
    kind: 'removed',
    state: {
      cups: remaining.map((cup) => cloneCup(cup)),
      activeCupId: nextActive,
    },
  };
}

export type ReorderCupsResult =
  | { kind: 'reordered'; state: CupsState }
  | { kind: 'invalid_order'; state: CupsState };

export function reorderCups(
  state: CupsState,
  orderedCupIds: readonly string[],
): ReorderCupsResult {
  const ids = new Set(orderedCupIds);
  if (
    orderedCupIds.length !== state.cups.length ||
    ids.size !== state.cups.length ||
    state.cups.some((cup) => !ids.has(cup.id))
  ) {
    return { kind: 'invalid_order', state: cloneState(state) };
  }

  const byId = new Map(state.cups.map((cup) => [cup.id, cup]));
  const cups = orderedCupIds.map((id, order) => ({ ...byId.get(id)!, order }));
  return {
    kind: 'reordered',
    state: {
      cups: cups.map((cup) => cloneCup(cup)),
      activeCupId: state.activeCupId,
    },
  };
}

export function recipeSummary(cup: Cup): {
  sweetness: SweetnessLevel;
  ice: IceLevel;
  toppings: { label: string; strength: ToppingStrength }[];
} {
  return {
    sweetness: cup.sweetness,
    ice: cup.ice,
    toppings: cup.toppings.map(({ label, strength }) => ({ label, strength })),
  };
}

export type Cup = v.InferOutput<typeof CupSchema>;
export type Topping = v.InferOutput<typeof ToppingSchema>;
export type AvoidRule = v.InferOutput<typeof AvoidRuleSchema>;
export type InfoSubscription = v.InferOutput<typeof InfoSubscriptionSchema>;
export type CupsState = v.InferOutput<typeof CupsStateSchema>;
