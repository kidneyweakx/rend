import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
  CUP_NAME_MAX_GRAPHEMES,
  MAX_CUPS,
  MAX_TOPPINGS_PER_CUP,
  AvoidRuleSchema,
  CupsStateSchema,
  ToppingSchema,
  addCup,
  addTopping,
  applyRecipe,
  createDefaultCup,
  countGraphemes,
  normalizeTarget,
  removeCup,
  removeTopping,
  renameCup,
  reorderCups,
  replaceTopping,
  recipeSummary,
  setIce,
  setSweetness,
  setToppingStrength,
  type Cup,
  type CupsState,
  type Topping,
} from '../src/cups';

const NOW = 1_800_000_000_000;

function cup(overrides: Partial<Cup> = {}): Cup {
  return {
    ...createDefaultCup({ id: 'cup-1', name: '日常杯', now: NOW }),
    ...overrides,
  };
}

function topping(
  overrides: {
    id?: string;
    kind?: 'semantic' | 'person' | 'format';
    label?: string;
    strength?: 'light' | 'normal' | 'extra';
    target?: string;
    createdBy?: 'user' | 'accepted_suggestion';
  } = {},
): Topping {
  return {
    id: 'topping-1',
    kind: 'semantic',
    label: '咖啡',
    strength: 'normal',
    target: '咖啡',
    createdBy: 'user',
    ...overrides,
  } as Topping;
}

function state(cups: Cup[] = [cup()]): CupsState {
  return { cups, activeCupId: cups[0]?.id ?? 'missing' };
}

describe('target and grapheme helpers', () => {
  test('normalizes display input without confusing identity ids', () => {
    expect(normalizeTarget('  ＣＡＦＥ́  ')).toBe('café');
    expect(countGraphemes('👨‍👩‍👧‍👦')).toBe(1);
    expect(
      v.parse(ToppingSchema, {
        id: 'semantic-1',
        kind: 'semantic',
        label: 'Cafe',
        strength: 'normal',
        target: '  ＣＡＦＥ́  ',
        createdBy: 'user',
      }).target,
    ).toBe('café');
    expect(
      v.parse(AvoidRuleSchema, {
        id: 'author-avoid',
        kind: 'author',
        target: '  Author-1  ',
        createdAt: NOW,
      }).target,
    ).toBe('Author-1');
  });

  test('keeps a grapheme-bounded name within the declared limit', () => {
    const name = '貓'.repeat(CUP_NAME_MAX_GRAPHEMES);
    expect(
      v.safeParse(CupsStateSchema, {
        cups: [cup({ name })],
        activeCupId: 'cup-1',
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(CupsStateSchema, {
        cups: [cup({ name: `${name}貓` })],
        activeCupId: 'cup-1',
      }).success,
    ).toBe(false);
  });
});

describe('CupsStateSchema', () => {
  test('rejects a sixth topping and a third cup', () => {
    const sixToppings = Array.from(
      { length: MAX_TOPPINGS_PER_CUP + 1 },
      (_, index) =>
        topping({
          id: `topping-${index}`,
          target: `target-${index}`,
          label: `標籤${index}`,
        }),
    );
    expect(
      v.safeParse(CupsStateSchema, {
        cups: [cup({ toppings: sixToppings })],
        activeCupId: 'cup-1',
      }).success,
    ).toBe(false);

    const threeCups = [
      cup({ id: 'cup-1', order: 0 }),
      cup({ id: 'cup-2', order: 1 }),
      cup({ id: 'cup-3', order: 2 }),
    ];
    expect(
      v.safeParse(CupsStateSchema, { cups: threeCups, activeCupId: 'cup-1' })
        .success,
    ).toBe(false);
  });

  test('requires contiguous unique order and an existing active cup', () => {
    const cups = [
      cup({ id: 'cup-1', order: 0 }),
      cup({ id: 'cup-2', order: 2 }),
    ];
    expect(
      v.safeParse(CupsStateSchema, { cups, activeCupId: 'cup-2' }).success,
    ).toBe(false);
    expect(
      v.safeParse(CupsStateSchema, {
        cups: [cup({ id: 'cup-1', order: 0 }), cup({ id: 'cup-1', order: 1 })],
        activeCupId: 'cup-1',
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(CupsStateSchema, { cups: [cup()], activeCupId: 'missing' })
        .success,
    ).toBe(false);
  });

  test('compares topping identity by kind and normalized target', () => {
    const duplicate = topping({ id: 'topping-2', target: ' ＣＡＦＥ ' });
    expect(
      v.safeParse(CupsStateSchema, {
        cups: [cup({ toppings: [topping({ target: 'cafe' }), duplicate] })],
        activeCupId: 'cup-1',
      }).success,
    ).toBe(false);

    const differentIdentity = topping({
      id: 'topping-2',
      kind: 'person',
      target: 'Author-1',
    });
    expect(
      v.safeParse(CupsStateSchema, {
        cups: [cup({ toppings: [topping(), differentIdentity] })],
        activeCupId: 'cup-1',
      }).success,
    ).toBe(true);
  });
});

describe('topping transitions', () => {
  test('returns duplicate instead of consuming a slot', () => {
    const existing = topping();
    const result = addTopping(
      cup({ toppings: [existing] }),
      topping({ id: 'new', target: ' 咖啡 ' }),
    );
    expect(result).toEqual({ kind: 'duplicate', existingId: existing.id });
  });

  test('returns the current toppings when a sixth topping needs replacement', () => {
    const toppings = Array.from({ length: MAX_TOPPINGS_PER_CUP }, (_, index) =>
      topping({
        id: `topping-${index}`,
        target: `target-${index}`,
        label: `標籤${index}`,
      }),
    );
    const result = addTopping(
      cup({ toppings }),
      topping({ id: 'new', target: 'new-target' }),
    );
    expect(result.kind).toBe('replace_required');
    if (result.kind === 'replace_required')
      expect(result.toppings).toEqual(toppings);
  });

  test('replaces one topping atomically and refuses a duplicate target', () => {
    const first = topping({ id: 'first', target: 'first' });
    const second = topping({ id: 'second', target: 'second' });
    const replaced = replaceTopping(
      cup({ toppings: [first, second] }),
      'first',
      {
        ...first,
        id: 'third',
        target: 'third',
      },
    );
    expect(replaced.kind).toBe('replaced');
    if (replaced.kind === 'replaced')
      expect(replaced.cup.toppings.map((item) => item.id)).toEqual([
        'third',
        'second',
      ]);

    const duplicate = replaceTopping(
      cup({ toppings: [first, second] }),
      'first',
      {
        ...first,
        id: 'third',
        target: ' second ',
      },
    );
    expect(duplicate).toEqual({ kind: 'duplicate', existingId: 'second' });
  });

  test('updates, removes, and renames without mutating the active value', () => {
    const original = cup({ toppings: [topping()] });
    const strength = setToppingStrength(original, 'topping-1', 'extra');
    expect(strength.kind).toBe('updated');
    if (strength.kind === 'updated')
      expect(strength.cup.toppings[0]?.strength).toBe('extra');
    expect(original.toppings[0]?.strength).toBe('normal');

    const removed = removeTopping(original, 'topping-1');
    expect(removed.kind).toBe('removed');
    if (removed.kind === 'removed') expect(removed.cup.toppings).toEqual([]);

    const renamed = renameCup(original, '  早餐杯  ');
    expect(renamed.kind).toBe('renamed');
    if (renamed.kind === 'renamed') expect(renamed.cup.name).toBe('早餐杯');
  });
});

describe('recipe transitions', () => {
  test('applies a valid recipe once and increments revision', () => {
    const active = cup({ revision: 4, updatedAt: NOW });
    const result = applyRecipe(
      active,
      {
        sweetness: 75,
        ice: 'less',
        toppings: [topping({ strength: 'extra' })],
      },
      NOW + 100,
    );
    expect(result.kind).toBe('applied');
    if (result.kind === 'applied') {
      expect(result.cup.revision).toBe(5);
      expect(result.cup.updatedAt).toBe(NOW + 100);
      expect(result.cup.sweetness).toBe(75);
    }
  });

  test('leaves the active recipe and revision untouched when draft validation fails', () => {
    const active = cup({ revision: 4, updatedAt: NOW, toppings: [topping()] });
    const result = applyRecipe(
      active,
      {
        sweetness: 75,
        ice: 'less',
        toppings: Array.from({ length: MAX_TOPPINGS_PER_CUP + 1 }, (_, index) =>
          topping({
            id: `topping-${index}`,
            target: `target-${index}`,
            label: `標籤${index}`,
          }),
        ),
      },
      NOW + 100,
    );
    expect(result.kind).toBe('invalid');
    expect(active.revision).toBe(4);
    expect(active.updatedAt).toBe(NOW);
    expect(active.toppings).toHaveLength(1);
  });

  test('updates scalar recipe controls and returns structured summary data', () => {
    const active = cup({ toppings: [topping()] });
    const sweet = setSweetness(active, 0);
    const iced = setIce(active, 'none');
    expect(sweet.kind).toBe('updated');
    expect(iced.kind).toBe('updated');
    expect(recipeSummary(active)).toEqual({
      sweetness: 50,
      ice: 'normal',
      toppings: [{ label: '咖啡', strength: 'normal' }],
    });
  });
});

describe('cup collection transitions', () => {
  test('adds at most two cups and removes the active cup safely', () => {
    const first = cup();
    const second = createDefaultCup({ id: 'cup-2', name: '工作杯', now: NOW });
    const added = addCup(state([first]), {
      id: second.id,
      name: second.name,
      now: NOW,
    });
    expect(added.kind).toBe('added');
    if (added.kind !== 'added') return;

    const third = addCup(added.state, {
      id: 'cup-3',
      name: '第三杯',
      now: NOW,
    });
    expect(third.kind).toBe('limit_reached');

    const removed = removeCup(added.state, 'cup-1');
    expect(removed.kind).toBe('removed');
    if (removed.kind === 'removed') {
      expect(removed.state.cups).toHaveLength(1);
      expect(removed.state.activeCupId).toBe('cup-2');
      expect(removed.state.cups[0]?.order).toBe(0);
    }

    expect(removeCup(state([first]), first.id).kind).toBe('last_cup');
  });

  test('reorders cups while keeping orders contiguous', () => {
    const cups = [
      cup({ id: 'cup-1', order: 0 }),
      cup({ id: 'cup-2', order: 1 }),
    ];
    const result = reorderCups({ cups, activeCupId: 'cup-1' }, [
      'cup-2',
      'cup-1',
    ]);
    expect(result.kind).toBe('reordered');
    if (result.kind === 'reordered') {
      expect(result.state.cups.map((item) => [item.id, item.order])).toEqual([
        ['cup-2', 0],
        ['cup-1', 1],
      ]);
    }
  });
});
