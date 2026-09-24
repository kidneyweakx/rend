// 多一點／少一點／避雷 (§14.1), as pure transitions over the cup and avoid
// state. The sheet draws them; nothing here renders, persists or fetches.
//
// ## 「多一點」 is the only suggestion source (§7.4, §21.2-12)
//
// No background accumulator, no dwell, no pending suggestion object. The options
// are computed at the moment of the tap, from what *this post* actually carries:
// its topics, its author, its length form. Every option on screen can be pointed
// back to the post that produced it — which is what makes the sentence 「這篇有
// #咖啡」 true rather than a guess about the reader.
//
// Semantic neighbour concepts (§7.4's fourth source) are deliberately not
// offered: naming a concept near a post needs a vocabulary this build does not
// have, and an invented concept name would be exactly the claim §3.3 refused.
//
// ## 「少一點」 creates no hidden weight
//
// It only walks an existing topping down extra → normal → light → removed, in
// the open, through the same `applyRecipe` the editor uses. With no topping to
// walk down, the sheet offers dismiss or avoid — never a negative score that
// the recipe does not show.

import {
  addTopping,
  applyRecipe,
  formatSource,
  parseSourceId,
  removeTopping,
  replaceTopping,
  scoreCandidateDetails,
  setToppingStrength,
  toRankable,
  TOPPING_FORMAT_TARGETS,
  TOPPING_LABEL_MAX_GRAPHEMES,
  type AvoidRule,
  type AvoidRuleKind,
  type Cup,
  type CupsState,
  type DeliveryReason,
  type Post,
  type Topping,
  type ToppingFormatTarget,
  type ToppingStrength,
} from "@repo/core";
import { suggestionTargetHash, suggestionTargetKey } from "../algorithm/declined-suggestions";
import { hasAvoidRule } from "../cups/avoids";

/** §7.4: 1–3 elements. */
export const MAX_MORE_OPTIONS = 3;

export type MoreOption =
  | { kind: "semantic"; source: "topic"; target: string; label: string; declined: boolean }
  | { kind: "person"; source: "author"; target: string; label: string; declined: boolean }
  | {
      kind: "format";
      source: "length" | "emoji";
      target: ToppingFormatTarget;
      /** Translated at the edge — format labels are UI strings (rule 11). */
      label: null;
      declined: boolean;
    };

/**
 * Which format toppings this post would satisfy, judged by core's own scorer.
 *
 * Asked of core rather than re-derived, because the short/long boundary is a
 * scoring constant covered by `SCORING_VERSION` — a copy here would drift the
 * day somebody retunes it, and 「多一點短文」 would then offer a topping that
 * does not boost the post it was offered from.
 */
export function formatTargetsOf(
  post: Post,
  deliveryReasons: readonly DeliveryReason[] = [{ kind: "explore" }],
): ToppingFormatTarget[] {
  const candidate = toRankable(post, deliveryReasons);
  return TOPPING_FORMAT_TARGETS.filter((target) => {
    const topping: Topping = {
      id: `probe-${target}`,
      kind: "format",
      label: target,
      strength: "normal",
      target,
      createdBy: "user",
    };
    const details = scoreCandidateDetails(candidate, {
      candidates: [candidate],
      now: post.createdAt,
      recipe: { sweetness: 50, ice: "none", toppings: [topping] },
    });
    return details.contributions.personAndFormatToppings > 0;
  });
}

/**
 * The 「多一點」 options for one post (§7.4).
 *
 * Order interleaves kinds — first topic, author, length, emoji, then the rest
 * of the topics — so a post with five hashtags does not crowd its author out of
 * a three-item list. Options already in this cup, or already avoided, are not
 * offered at all; ones declined in the last 30 days (`declinedHashes`) are
 * moved behind the others rather than hidden, which is all §7.4 asks.
 */
export function moreOptionsForPost(
  post: Post,
  cup: Cup,
  avoids: readonly AvoidRule[],
  declinedHashes: ReadonlySet<string>,
): MoreOption[] {
  const inCup = new Set(
    cup.toppings.map((topping) =>
      suggestionTargetKey(topping.kind, topping.target),
    ),
  );
  const seen = new Set<string>();
  const options: MoreOption[] = [];

  const push = (option: Omit<MoreOption, "declined"> & { declined?: boolean }) => {
    const key = suggestionTargetKey(option.kind, option.target);
    if (inCup.has(key) || seen.has(key)) return;
    seen.add(key);
    options.push({
      ...option,
      declined: declinedHashes.has(suggestionTargetHash(option.kind, option.target)),
    } as MoreOption);
  };

  const topics = post.topics.filter(
    (topic) =>
      !hasAvoidRule(avoids, "keyword", topic) &&
      !hasAvoidRule(avoids, "semantic", topic),
  );
  const [firstTopic, ...otherTopics] = topics;
  if (firstTopic !== undefined) push(topicOption(firstTopic));
  if (!hasAvoidRule(avoids, "author", post.author.id)) {
    push({
      kind: "person",
      source: "author",
      target: post.author.id,
      label: clampLabel(post.author.handle),
    });
  }
  const formats = formatTargetsOf(post);
  const length = formats.find(
    (target) => target === "short_text" || target === "long_text",
  );
  if (length) push({ kind: "format", source: "length", target: length, label: null });
  if (formats.includes("has_emoji")) {
    push({ kind: "format", source: "emoji", target: "has_emoji", label: null });
  }
  for (const topic of otherTopics) push(topicOption(topic));

  const fresh = options.filter((option) => !option.declined);
  const declined = options.filter((option) => option.declined);
  return [...fresh, ...declined].slice(0, MAX_MORE_OPTIONS);
}

function topicOption(topic: string): Omit<MoreOption, "declined"> {
  return {
    kind: "semantic",
    source: "topic",
    target: topic,
    label: clampLabel(`#${topic}`),
  };
}

/** §7.2: labels are at most 24 graphemes. Code points are never fewer. */
function clampLabel(label: string): string {
  return Array.from(label.trim()).slice(0, TOPPING_LABEL_MAX_GRAPHEMES).join("");
}

export function toppingFromOption(
  option: MoreOption,
  label: string,
  id: string,
): Topping {
  return {
    id,
    kind: option.kind,
    label: clampLabel(label),
    strength: "normal",
    target: option.target,
    createdBy: "accepted_suggestion",
  };
}

export type CupChangeResult =
  | { kind: "applied"; state: CupsState; cup: Cup }
  /** §7.2: five toppings already. The caller shows which one would be replaced. */
  | { kind: "replace_required"; toppings: Topping[] }
  | { kind: "duplicate" }
  | { kind: "not_found" }
  | { kind: "invalid" };

/**
 * Accept one 「多一點」 option into a cup: the only way a suggestion ever
 * affects ranking (§7.4 「選了才建立 topping，選了才 revision + 1」).
 *
 * Goes through `applyRecipe`, so the revision bump and schema check are the
 * editor's own. `replaceId` is the §7.2 replace flow's answer.
 */
export function acceptMoreOption(
  state: CupsState,
  cupId: string,
  topping: Topping,
  now: number,
  replaceId?: string,
): CupChangeResult {
  const cup = state.cups.find((candidate) => candidate.id === cupId);
  if (!cup) return { kind: "not_found" };

  let next: Cup;
  if (replaceId !== undefined) {
    const replaced = replaceTopping(cup, replaceId, topping);
    if (replaced.kind === "duplicate") return { kind: "duplicate" };
    if (replaced.kind === "not_found") return { kind: "not_found" };
    next = replaced.cup;
  } else {
    const added = addTopping(cup, topping);
    if (added.kind === "duplicate") return { kind: "duplicate" };
    if (added.kind === "replace_required") {
      return { kind: "replace_required", toppings: added.toppings };
    }
    next = added.cup;
  }
  return applyToState(state, cup, next, now);
}

/** extra → normal → light → removed. `null` means the next step is removal. */
export function nextWeakerStrength(strength: ToppingStrength): ToppingStrength | null {
  if (strength === "extra") return "normal";
  if (strength === "normal") return "light";
  return null;
}

/** 「少一點」 on one topping that lifted this post: one explicit step down. */
export function stepDownTopping(
  state: CupsState,
  cupId: string,
  toppingId: string,
  now: number,
): CupChangeResult {
  const cup = state.cups.find((candidate) => candidate.id === cupId);
  const topping = cup?.toppings.find((candidate) => candidate.id === toppingId);
  if (!cup || !topping) return { kind: "not_found" };

  const weaker = nextWeakerStrength(topping.strength);
  const changed =
    weaker === null
      ? removeTopping(cup, toppingId)
      : setToppingStrength(cup, toppingId, weaker);
  if (changed.kind === "not_found") return { kind: "not_found" };
  return applyToState(state, cup, changed.cup, now);
}

function applyToState(
  state: CupsState,
  cup: Cup,
  next: Cup,
  now: number,
): CupChangeResult {
  const applied = applyRecipe(
    cup,
    { sweetness: next.sweetness, ice: next.ice, toppings: next.toppings },
    now,
  );
  if (applied.kind !== "applied") return { kind: "invalid" };
  return {
    kind: "applied",
    cup: applied.cup,
    state: {
      ...state,
      cups: state.cups.map((candidate) =>
        candidate.id === cup.id ? applied.cup : candidate,
      ),
    },
  };
}

export interface AvoidOption {
  kind: AvoidRuleKind;
  target: string;
  /** What the person sees. Never the only record — the rule stores `target`. */
  label: string;
  source: "author" | "source" | "topic";
}

/**
 * The 「避雷」 options a post offers: its author, the channels it arrived
 * through, and its topics as exact keywords. Already-avoided ones are left out.
 *
 * Topics become `keyword` rather than `semantic` avoids: a keyword rule is
 * enforced by exact text in every build, while a semantic one is suspended
 * whenever the model is (§7.3) — and 「避雷」 is promised as a hard rule.
 */
export function avoidOptionsForPost(
  post: Post,
  deliveryReasons: readonly DeliveryReason[],
  avoids: readonly AvoidRule[],
): AvoidOption[] {
  const options: AvoidOption[] = [];
  if (!hasAvoidRule(avoids, "author", post.author.id)) {
    options.push({
      kind: "author",
      target: post.author.id,
      label: post.author.handle,
      source: "author",
    });
  }
  const sources = new Set<string>();
  for (const reason of deliveryReasons) {
    if (reason.kind !== "subscribed_source" || sources.has(reason.sourceId)) continue;
    sources.add(reason.sourceId);
    if (hasAvoidRule(avoids, "source", reason.sourceId)) continue;
    const ref = parseSourceId(reason.sourceId);
    options.push({
      kind: "source",
      target: reason.sourceId,
      label: ref ? formatSource(ref) : reason.sourceId,
      source: "source",
    });
  }
  for (const topic of post.topics) {
    if (hasAvoidRule(avoids, "keyword", topic)) continue;
    options.push({ kind: "keyword", target: topic, label: `#${topic}`, source: "topic" });
  }
  return options;
}
