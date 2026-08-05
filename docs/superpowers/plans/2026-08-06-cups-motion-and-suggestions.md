# Cups Motion and Suggestions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the cups editor feel like a real drink recipe: show a readable animated cup, explain sweetness and ice in terms of feed behavior, and let the app suggest local topics/authors before exposing manual topping entry.

**Architecture:** Keep `@repo/core` as the source of truth for Cup/Topping transitions and keep all suggestion computation on-device. Extract the pure post-to-topping suggestion mapping into `apps/mobile/libs/cups/suggestions.ts`, isolate the Reanimated cup illustration in `CupVisual.tsx`, and keep `CupEditor` responsible for draft persistence, applying recipes, and composing localized copy.

**Tech Stack:** Expo SDK 57, React Native 0.86, Expo Router, Reanimated 4.5, `@repo/core`, MMKV-backed draft storage, flat JSON i18n.

---

### Task 1: Define the local topping suggestion contract with tests

**Files:**
- Create: `apps/mobile/libs/cups/suggestions.ts`
- Test: `apps/mobile/libs/cups/suggestions.test.ts`

- [ ] **Step 1: Write the failing pure tests**

Create a test fixture using the real `Post` shape from the existing test helpers and assert the behavior at the public helper boundary:

```ts
import { describe, expect, test } from "bun:test";
import { makePost } from "../algorithm/test-helpers";
import { recipeToppingSuggestions } from "./suggestions";

describe("recipeToppingSuggestions", () => {
  test("extracts real topics and authors without duplicate targets", () => {
    const first = makePost({
      id: "post-a",
      topics: ["咖啡", "日常"],
      author: { id: "author-a", handle: "軟爛的水豚#aaaa" },
    });
    const second = makePost({
      id: "post-b",
      topics: ["咖啡"],
      author: { id: "author-a", handle: "軟爛的水豚#aaaa" },
    });

    expect(recipeToppingSuggestions([first, second], [])).toEqual([
      { kind: "semantic", label: "#咖啡", target: "咖啡", source: "local" },
      { kind: "semantic", label: "#日常", target: "日常", source: "local" },
      { kind: "person", label: "軟爛的水豚#aaaa", target: "author-a", source: "local" },
    ]);
  });

  test("filters targets already in the cup and uses safe fallback when local posts are unavailable", () => {
    const existing = {
      id: "topping-a",
      kind: "semantic" as const,
      label: "#咖啡",
      strength: "normal" as const,
      target: "咖啡",
      createdBy: "user" as const,
    };

    expect(recipeToppingSuggestions([], [existing])).toEqual(
      expect.arrayContaining([
        { kind: "semantic", label: "#隨便啦", target: "隨便啦", source: "fallback" },
      ]),
    );
    expect(recipeToppingSuggestions([], [existing]).some((item) => item.target === "咖啡")).toBe(false);
  });
});
```

- [ ] **Step 2: Run the focused test and confirm it fails**

Run: `bun test apps/mobile/libs/cups/suggestions.test.ts`

Expected: FAIL because `./suggestions` and `recipeToppingSuggestions` do not exist yet.

- [ ] **Step 3: Implement the minimal pure helper**

Define a `ToppingSuggestion` type with `kind: "semantic" | "person"`, `label`, `target`, and `source: "local" | "fallback"`. Iterate local posts in input order, add each topic once as `semantic`, add each author id once as `person`, skip targets already present in the current toppings using normalized `(kind, target)` keys, and cap the result at six local suggestions. If no local result remains, iterate `SUGGESTED_TOPICS` and return up to six fallback semantic suggestions, still skipping existing targets. Do not include counts, scores, randomness, or network calls.

The implementation boundary is:

```ts
export interface ToppingSuggestion {
  kind: "semantic" | "person";
  label: string;
  target: string;
  source: "local" | "fallback";
}

export function recipeToppingSuggestions(
  posts: readonly Post[],
  existing: readonly Topping[],
): ToppingSuggestion[];
```

Implement the `used` and `seen` keys with `normalizeTarget`, add topics before each post's author, return the local list when non-empty, and otherwise map `SUGGESTED_TOPICS` to fallback semantic suggestions. The helper must not create Topping ids; the UI creates an id only after the user taps a suggestion.

- [ ] **Step 4: Run the focused test and confirm it passes**

Run: `bun test apps/mobile/libs/cups/suggestions.test.ts`

Expected: PASS for both tests.

- [ ] **Step 5: Commit the pure helper**

```bash
git add apps/mobile/libs/cups/suggestions.ts apps/mobile/libs/cups/suggestions.test.ts
git commit -m "feat: suggest local cup toppings"
```

### Task 2: Add localized recipe explanations and suggestion-sheet copy

**Files:**
- Modify: `apps/mobile/libs/i18n/locales/zh-Hant.json`
- Modify: `apps/mobile/libs/i18n/locales/en.json`

- [ ] **Step 1: Add the exact copy keys used by the editor**

Add matching keys to both catalogs for: `cups.sweetness.help`, `cups.sweetness.description.0/25/50/75/100`, `cups.ice.help`, `cups.ice.description.extra/normal/less/none`, `cups.summary.empty`, `cups.summary.value`, `cups.visual.empty`, `cups.visual.applied`, `cups.topping.suggestions.title`, `cups.topping.suggestions.local`, `cups.topping.suggestions.fallback`, `cups.topping.custom`, `cups.topping.custom.title`, `cups.topping.custom.action`, and `cups.topping.suggestions.kind.semantic/person`.

Use copy that states behavior rather than claiming personal knowledge. The Traditional Chinese values are:

```json
{
  "cups.sweetness.help": "甜度會調整探索的主動程度，不是糖分數字。",
  "cups.sweetness.description.0": "只看明確追蹤與已訂閱頻道，不放純探索。",
  "cups.sweetness.description.25": "少量保守地探索相近主題與新作者。",
  "cups.sweetness.description.50": "熟人、頻道與探索平均競爭。",
  "cups.sweetness.description.75": "提高語意相近內容與陌生作者的機會。",
  "cups.sweetness.description.100": "以探索為主，但仍遵守所有 server 與避雷底線。",
  "cups.ice.help": "冰量代表你想讀的篇幅，不會繞過安全篩選。",
  "cups.ice.description.extra": "強烈偏短內容，適合快速掃過。",
  "cups.ice.description.normal": "長短內容混合。",
  "cups.ice.description.less": "降低長文的篇幅扣分。",
  "cups.ice.description.none": "取消長文扣分，長短內容按其他配方條件競爭。",
  "cups.summary.empty": "無加料",
  "cups.summary.value": "{sweetness}、{ice}、加料：{toppings}",
  "cups.visual.empty": "還沒有加料",
  "cups.visual.applied": "已搖好",
  "cups.topping.suggestions.title": "app 幫你想到",
  "cups.topping.suggestions.local": "來自目前本機候選的話題與作者",
  "cups.topping.suggestions.fallback": "目前沒有本機候選，先從 app 的安全起始提示開始",
  "cups.topping.suggestions.kind.semantic": "話題",
  "cups.topping.suggestions.kind.person": "作者",
  "cups.topping.custom": "自己建立",
  "cups.topping.custom.title": "自己建立加料",
  "cups.topping.custom.action": "建立並加入"
}
```

Add these exact English values:

```json
{
  "cups.sweetness.help": "Sweetness changes how actively this cup explores.",
  "cups.sweetness.description.0": "Only explicit follows and subscribed channels; no pure Explore.",
  "cups.sweetness.description.25": "A small, conservative amount of nearby topics and new authors.",
  "cups.sweetness.description.50": "Following, channels, and Explore compete evenly.",
  "cups.sweetness.description.75": "More room for semantically nearby posts and unfamiliar authors.",
  "cups.sweetness.description.100": "Discovery-heavy, while server and avoid safeguards still apply.",
  "cups.ice.help": "Ice describes the reading length you want; it never bypasses safety filters.",
  "cups.ice.description.extra": "Strongly favors short posts for quick scans.",
  "cups.ice.description.normal": "Mixes short and long posts.",
  "cups.ice.description.less": "Reduces the long-post length penalty.",
  "cups.ice.description.none": "Removes the long-post penalty; other recipe settings still decide.",
  "cups.summary.empty": "No toppings",
  "cups.summary.value": "{sweetness}, {ice}, toppings: {toppings}",
  "cups.visual.empty": "No toppings yet",
  "cups.visual.applied": "Cup updated",
  "cups.topping.suggestions.title": "Suggested by the app",
  "cups.topping.suggestions.local": "From topics and authors in your local candidates",
  "cups.topping.suggestions.fallback": "No local candidates yet; start with a safe app suggestion",
  "cups.topping.suggestions.kind.semantic": "Topic",
  "cups.topping.suggestions.kind.person": "Author",
  "cups.topping.custom": "Create your own",
  "cups.topping.custom.title": "Create a topping",
  "cups.topping.custom.action": "Create and add"
}
```

- [ ] **Step 2: Run the i18n test**

Run: `bun test apps/mobile/__tests__/i18n.test.ts`

Expected: PASS with both catalogs accepting the new keys.

### Task 3: Build the tactile animated cup visual

**Files:**
- Create: `apps/mobile/components/cups/CupVisual.tsx`

- [ ] **Step 1: Add the component and its props**

Export `CupVisual` with props `{ toppings: readonly Topping[]; summary: string; emptyLabel: string; appliedLabel: string; feedbackToken: number }`. Use `useTheme`, `useReducedMotion`, `useSharedValue`, `useAnimatedStyle`, `withSequence`, `withTiming`, `withDelay`, and `withSpring` from Reanimated. Render the cup from themed `View`s: lid, straw, cup body, and topping balls with their accessible labels.

- [ ] **Step 2: Implement interruptible apply feedback**

When `feedbackToken` changes, start these shared values directly so a new token cancels and retargets the old animation:

```ts
translateX.value = withSequence(
  withTiming(-4, { duration: 45 }),
  withTiming(7, { duration: 90 }),
  withTiming(-6, { duration: 90 }),
  withTiming(3, { duration: 80 }),
  withSpring(0, Motion.springSoft),
);
rotation.value = withSequence(
  withTiming(-3, { duration: 45 }),
  withTiming(7, { duration: 90 }),
  withTiming(-6, { duration: 90 }),
  withTiming(3, { duration: 80 }),
  withSpring(0, Motion.springSoft),
);
```

Apply the same motion family to a delayed topping `translateY` follow-through. For reduced motion, skip translation/rotation and animate only an opacity status crossfade totaling 150ms. Keep the status label mounted and animate opacity; do not animate layout, height, padding, or color.

- [ ] **Step 3: Add a focused static motion review**

Run: `rg -n "withSequence|withSpring|withTiming|transform|opacity|feedbackToken|useReducedMotion" apps/mobile/components/cups/CupVisual.tsx`

Expected: the file contains only transform/opacity animation properties, an explicit reduced-motion branch, and no `scale(0)`, `ease-in`, layout animation, or queued animation array.

### Task 4: Wire the editor to the cup visual, explanations, and suggestions

**Files:**
- Modify: `apps/mobile/components/cups/CupEditor.tsx`

- [ ] **Step 1: Replace recipe-area shake state with a feedback token**

Remove `shake`, `fade`, `animatedRecipeStyle`, and `playApplyFeedback`. Add `const [feedbackToken, setFeedbackToken] = useState(0)`. After `onSaveState`, draft clear, recovery reset, and save-error reset all succeed, call `setFeedbackToken((value) => value + 1)`. Do not increment it in either invalid or catch paths.

- [ ] **Step 2: Compose real local suggestions from the preview**

Import `recipeToppingSuggestions` and compute `const toppingSuggestions = useMemo(() => recipeToppingSuggestions(preview.kind === "ready" ? preview.posts : [], draft.toppings), [draft.toppings, preview])`. Pass the result to `ToppingAddSheet`; convert a clicked suggestion into a new Topping with a generated local id, its suggestion kind/label/target, `strength: "normal"`, and `createdBy: "accepted_suggestion"`.

- [ ] **Step 3: Add the CupVisual and human-readable summary**

Import `CupVisual`, calculate localized labels for the current draft sweetness and ice, build topping summary labels from the draft (or `t("cups.summary.empty")` when empty), and render `CupVisual` above the recipe controls. Pass `feedbackToken`, `t("cups.visual.empty")`, `t("cups.visual.applied")`, and the summary string.

- [ ] **Step 4: Expand ChoiceSection copy and press feedback**

Pass `help` and a `descriptions` array for sweetness and ice. Render the help text and selected description below the options. Keep each option at the existing 48pt target; add a small interruptible 0.97 press scale using a local `useSharedValue` in a focused option component, and set the accessibility label/value to include the description. Do not add a full selection animation or per-tick haptic.

- [ ] **Step 5: Convert the topping sheet to suggestion-first**

Render the app-suggested chips with `ThemedButton size="sm" variant="secondary"`, show the local/fallback provenance copy, and add a secondary `自己建立` button that expands the existing kind/target/label form. Keep the existing format options, validation, duplicate behavior, and replace flow unchanged for custom entries.

- [ ] **Step 6: Add lightweight section entrance motion**

Wrap the switcher, title, visual, recipe and preview in Reanimated entering builders with 30–60ms stagger. Use `FadeIn` only for reduced motion and `FadeInDown` with a short ease-out builder for normal motion. Do not block interaction on the stagger and do not animate frequently updated list items.

- [ ] **Step 7: Run the mobile typecheck**

Run: `bun run --cwd apps/mobile check-types`

Expected: exit 0 with no type errors. Fix any catalog key, Reanimated builder, or Topping union errors before continuing.

### Task 5: Apply the route-level scroll/accessibility polish

**Files:**
- Modify: `apps/mobile/app/(tabs)/cups.tsx`

- [ ] **Step 1: Make the cups ScrollView use automatic inset adjustment**

Add `contentInsetAdjustmentBehavior="automatic"` to the page `ScrollView`, preserving the existing bottom padding for the floating tab bar. Do not move data loading into an async mount path.

- [ ] **Step 2: Run the mobile tests**

Run: `bun test apps/mobile`

Expected: all mobile tests pass, including cup storage/draft tests and the new suggestion tests.

### Task 6: Review the diff and verify the repository

**Files:**
- Review: all files changed by Tasks 1–5

- [ ] **Step 1: Inspect the diff for scope and localization**

Run: `git diff --stat && git diff --check && rg -n 'cups\.(sweetness|ice|topping|visual|summary)' apps/mobile/components/cups apps/mobile/app/'(tabs)'/cups.tsx`

Expected: no whitespace errors, no raw user-facing Chinese/English strings in the changed JSX, and no API/server files changed.

- [ ] **Step 2: Run the repository verification**

Run: `bun run check-types && bun run test`

Expected: exit 0. This repo has no `lint` script; use the existing repository contract plus `git diff --check` and the targeted motion review above.

- [ ] **Step 3: Review animations against Emil’s bar**

Use `review-animations` on the final diff. Confirm the review has no feel-breaking regression, no layout animation, no missing reduced-motion path, no `scale(0)`, no `ease-in`, and no animation on the high-frequency recipe controls beyond press feedback.

- [ ] **Step 4: Commit the implementation**

```bash
git add apps/mobile/components/cups/CupVisual.tsx apps/mobile/components/cups/CupEditor.tsx apps/mobile/libs/cups/suggestions.ts apps/mobile/libs/cups/suggestions.test.ts apps/mobile/libs/i18n/locales/zh-Hant.json apps/mobile/libs/i18n/locales/en.json 'apps/mobile/app/(tabs)/cups.tsx'
git commit -m "feat: polish cups editor motion and suggestions"
```
