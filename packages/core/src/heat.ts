// The 吵架演算法 detector: how likely is this text to start a fight?
//
// Pure and deterministic. The compose screen runs it on every keystroke to
// decide whether the primary button says 「發布」 or 「算了啦」; the API runs the
// same function on submit so the client cannot talk its way past it.
//
// Every signal carries the exact substring that triggered it. The UI shows
// those substrings verbatim — we never tell the user "this looks political"
// without being able to point at the word that made us think so.

import {
  ABSOLUTE_REPLACEMENTS,
  GENDER_TERMS,
  GUILT_PATTERNS,
  HOSTILE_REPLACEMENTS,
  POLITICS_TERMS,
} from './lexicon';

export type HeatSignalKind =
  | 'politics'
  | 'gender'
  | 'guilt'
  | 'hostility'
  | 'absolutes'
  | 'exclamation'
  | 'repetition';

export type HeatLevel = 'calm' | 'warm' | 'hot';

export interface HeatSignal {
  kind: HeatSignalKind;
  /** The exact matched substring from the input. Never paraphrased. */
  match: string;
  weight: number;
}

export interface HeatReport {
  /** 0 = nothing detected, 1 = maximally spicy. */
  score: number;
  level: HeatLevel;
  signals: HeatSignal[];
}

// The three fight-starting kinds are weighted so that any one of them alone is
// only `warm` — worth softening, still publishable — while any two signals of
// that class together tip into `hot`. Being annoyed about a restaurant is warm;
// picking a fight with a person is hot.
const WEIGHTS: Record<HeatSignalKind, number> = {
  politics: 0.48,
  gender: 0.45,
  guilt: 0.45,
  hostility: 0.22,
  absolutes: 0.07,
  exclamation: 0.12,
  repetition: 0.1,
};

/** score ≥ this ⇒ the compose screen replaces 發布 with 算了啦. */
export const HOT_THRESHOLD = 0.6;
/** score ≥ this ⇒ the post is softened, dimmed and shrunk in the feed. */
export const WARM_THRESHOLD = 0.25;

/** Runs of two or more `!` / `！` — the emotion limiter from the spec. */
const EXCLAMATION_RUN = /[!！]{2,}/g;
/** Runs of three or more `?` / `？`, or any character repeated 4+ times. */
const REPETITION_RUN = /[?？]{3,}|(.)\1{3,}/g;

/** Placeholder left behind by a consumed match so shorter terms cannot re-fire on it. */
const CONSUMED = '　';

function longestFirst(table: Readonly<Record<string, string>>): string[] {
  return Object.keys(table).sort((a, b) => b.length - a.length);
}

const TERM_TABLES: readonly (readonly [readonly string[], HeatSignalKind])[] = [
  [longestFirst(HOSTILE_REPLACEMENTS), 'hostility'],
  [longestFirst(ABSOLUTE_REPLACEMENTS), 'absolutes'],
];

function levelFor(score: number): HeatLevel {
  if (score >= HOT_THRESHOLD) return 'hot';
  if (score >= WARM_THRESHOLD) return 'warm';
  return 'calm';
}

function pushTermMatches(
  signals: HeatSignal[],
  text: string,
  terms: readonly string[],
  kind: HeatSignalKind
): void {
  for (const term of terms) {
    if (text.includes(term)) {
      signals.push({ kind, match: term, weight: WEIGHTS[kind] });
    }
  }
}

/**
 * Score a draft. Repeated signals of the same kind stack with diminishing
 * returns, so one slur and ten slurs do not collapse to the same number while
 * a long post also cannot creep past the threshold on volume alone.
 */
export function analyzeHeat(input: string): HeatReport {
  const text = input ?? '';
  const signals: HeatSignal[] = [];

  pushTermMatches(signals, text, POLITICS_TERMS, 'politics');
  pushTermMatches(signals, text, GENDER_TERMS, 'gender');

  for (const pattern of GUILT_PATTERNS) {
    const hit = pattern.exec(text);
    if (hit) {
      signals.push({ kind: 'guilt', match: hit[0], weight: WEIGHTS.guilt });
    }
  }

  // Substring terms are matched longest-first and consumed as they hit, so a
  // term counts once instead of also firing every shorter term nested in it.
  let remaining = text;
  for (const [terms, kind] of TERM_TABLES) {
    for (const term of terms) {
      if (!remaining.includes(term)) continue;
      const parts = remaining.split(term);
      remaining = parts.join(CONSUMED);
      for (let i = 1; i < parts.length; i += 1) {
        signals.push({ kind, match: term, weight: WEIGHTS[kind] });
      }
    }
  }

  for (const match of text.matchAll(EXCLAMATION_RUN)) {
    signals.push({ kind: 'exclamation', match: match[0], weight: WEIGHTS.exclamation });
  }
  for (const match of text.matchAll(REPETITION_RUN)) {
    signals.push({ kind: 'repetition', match: match[0], weight: WEIGHTS.repetition });
  }

  const byKind = new Map<HeatSignalKind, number>();
  for (const signal of signals) {
    byKind.set(signal.kind, (byKind.get(signal.kind) ?? 0) + 1);
  }

  let score = 0;
  for (const [kind, count] of byKind) {
    // 1st hit full weight, 2nd half, 3rd a third… capped at 2× the base weight.
    let contribution = 0;
    for (let i = 0; i < count; i += 1) {
      contribution += WEIGHTS[kind] / (i + 1);
    }
    score += Math.min(contribution, WEIGHTS[kind] * 2);
  }

  const clamped = Math.min(1, Math.round(score * 1000) / 1000);
  return { score: clamped, level: levelFor(clamped), signals };
}

/**
 * The kinds that mean "this is a fight with a person", as opposed to being rude
 * about a restaurant. Exclamation marks and absolutes are noise; these three are
 * the thing 宵夜模式 exists to keep out.
 */
export const FIGHT_SIGNAL_KINDS: readonly HeatSignalKind[] = ['politics', 'gender', 'guilt'];

/**
 * True when a draft carries fight vocabulary at any strength.
 *
 * Distinct from `level === 'hot'`: a single political term scores 0.48 and is
 * only `warm`, which is deliberately publishable in the daytime. During night
 * snack hours it is not, and the declared category cannot be trusted to reflect
 * it — a client can label anything `food_treaty`.
 */
export function hasFightSignal(report: HeatReport): boolean {
  return report.signals.some((signal) => FIGHT_SIGNAL_KINDS.includes(signal.kind));
}

export interface VisualDamping {
  /** Multiplier for the post body opacity — hot posts literally fade. */
  opacity: number;
  /** Multiplier applied to the body font size — hot posts literally shrink. */
  fontScale: number;
}

/**
 * The visual half of the cooler: 「貼文字體會自動變淡、縮小」.
 *
 * Bounded so a maximally hot post is still legible (0.55 opacity / 0.82 scale)
 * — the point is to make shouting unrewarding, not unreadable.
 */
export function visualDamping(score: number): VisualDamping {
  const s = Math.min(1, Math.max(0, score));
  return {
    opacity: Math.round((1 - 0.45 * s) * 100) / 100,
    fontScale: Math.round((1 - 0.18 * s) * 100) / 100,
  };
}
