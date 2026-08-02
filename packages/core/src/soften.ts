// The rewrite half of the 字詞降溫器.
//
// Deterministic and shared: the compose screen previews the exact string the
// API will store, because both call this function. No randomness — a draft
// that previewed one way must not publish another way.
//
// The Gemini Flash path (see apps/api/src/ai) replaces `soften()` with a model
// rewrite when it is configured; the result then carries `engine:'gemini-flash'`
// so the UI can label it honestly. This file stays the offline default.

import { analyzeHeat, type HeatReport } from './heat';
import {
  CALM_KAOMOJI,
  CALM_MARK,
  HOSTILE_REPLACEMENTS,
  SOFT_REPLACEMENT_KEYS,
  SOFT_REPLACEMENTS,
  SOFT_TAIL,
} from './lexicon';

export type SoftenEngine = 'rules' | 'gemini-flash';

export type SoftenReason = 'hostility' | 'absolutes' | 'exclamation' | 'tail';

export interface SoftenChange {
  /** The exact text that was removed. Empty only for an appended tail. */
  from: string;
  /** The exact text that replaced it. */
  to: string;
  reason: SoftenReason;
}

export interface SoftenResult {
  original: string;
  text: string;
  changes: SoftenChange[];
  /** Heat of the original draft — this is what gates the 算了啦 button. */
  heat: HeatReport;
  /** Heat of the softened text — what the feed dims the post by. */
  residualHeat: HeatReport;
  engine: SoftenEngine;
}

const EXCLAMATION_RUN = /[!！]{2,}/gu;
const TRAILING_CALM = /[～~\s]+$/u;

/** 「！！！」→「～」, and a full four-plus-mark meltdown gets a kaomoji instead. */
function calmExclamations(text: string): { text: string; changes: SoftenChange[] } {
  const changes: SoftenChange[] = [];
  const next = text.replace(EXCLAMATION_RUN, (run) => {
    const to = run.length >= 4 ? CALM_KAOMOJI : CALM_MARK;
    changes.push({ from: run, to, reason: 'exclamation' });
    return to;
  });
  return { text: next, changes };
}

/**
 * Single left-to-right pass, longest key wins at each position.
 *
 * A pass-per-key `String.replace` chain would re-scan text it had already
 * rewritten and could soften its own output; scanning once cannot.
 */
function replaceTerms(text: string): { text: string; changes: SoftenChange[] } {
  const out: string[] = [];
  const changes: SoftenChange[] = [];
  let i = 0;

  while (i < text.length) {
    let hit: string | null = null;
    for (const key of SOFT_REPLACEMENT_KEYS) {
      if (text.startsWith(key, i)) {
        hit = key;
        break;
      }
    }
    if (hit) {
      const to = SOFT_REPLACEMENTS[hit] ?? hit;
      out.push(to);
      changes.push({
        from: hit,
        to,
        reason: hit in HOSTILE_REPLACEMENTS ? 'hostility' : 'absolutes',
      });
      i += hit.length;
      continue;
    }
    out.push(text[i] ?? '');
    i += 1;
  }

  return { text: out.join(''), changes };
}

function appendTail(text: string): { text: string; change: SoftenChange | null } {
  if (text.includes(SOFT_TAIL)) return { text, change: null };
  const stripped = text.replace(TRAILING_CALM, '');
  const removed = text.slice(stripped.length);
  return {
    text: `${stripped}${SOFT_TAIL}`,
    change: { from: removed, to: SOFT_TAIL, reason: 'tail' },
  };
}

/**
 * Cool a draft down. Returns the original untouched when nothing fired, so a
 * calm post is stored exactly as the user wrote it.
 */
export function soften(input: string): SoftenResult {
  const original = input ?? '';
  const heat = analyzeHeat(original);

  const exclaimed = calmExclamations(original);
  const replaced = replaceTerms(exclaimed.text);
  const changes = [...exclaimed.changes, ...replaced.changes];

  let text = replaced.text;
  if (changes.length > 0 && heat.level !== 'calm') {
    const tail = appendTail(text);
    text = tail.text;
    if (tail.change) changes.push(tail.change);
  }

  return {
    original,
    text,
    changes,
    heat,
    residualHeat: analyzeHeat(text),
    engine: 'rules',
  };
}

/** True when softening actually changed something — drives the 「已降溫」 badge. */
export function wasSoftened(result: SoftenResult): boolean {
  return result.changes.length > 0;
}
