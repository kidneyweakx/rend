// The seam where Gemini Flash lands.
//
// `softenerFor()` returns the deterministic rule softener from @repo/core unless
// AI_GATEWAY_BASE_URL, GEMINI_API_KEY and GEMINI_MODEL are all set, in which
// case it returns the Gemini Flash softener, routed through Cloudflare AI
// Gateway and metered by an `AiAllowance`.
//
// Only `POST /v1/soften` with `useAi` calls it (spec §3.3: AI is a button, not
// automatic). Publishing runs `rulesSoftener`, or adopts a rewrite this file
// already produced via the soften token — it never calls the model itself.
//
// Three rules hold for either implementation, and the Gemini path is written to
// obey them rather than being trusted to:
//
//  1. The model only ever produces *text*. Heat scores, the change list and the
//     engine label are computed here from that text — we never let a model tell
//     us how calm its own output was.
//  2. A model result that is empty, over the length limit, or hotter than the
//     rule output is discarded. Falling back is not a failure mode, it is the
//     design.
//  3. Whatever ends up being used is reported truthfully in `engine`, so the app
//     never shows an AI badge over a regex.

import { POST_MAX_LENGTH, analyzeHeat, soften as softenWithRules } from '@repo/core';
import type { SoftenResult } from '@repo/core';
import type { Env } from '../env';
import { geminiRewrite } from './gemini';

export interface Softener {
  soften(text: string): Promise<SoftenResult>;
}

const rulesSoftener: Softener = {
  async soften(text) {
    return softenWithRules(text);
  },
};

/**
 * The paid resource, as `softenerFor` sees it. spec.md §3.2.
 *
 * Two steps rather than one because the table in §3.2 is about *adoption*:
 * whether a call may be attempted is asked before spending a model call, but
 * the allowance is only spent once a rewrite has passed `acceptModelRewrite`.
 * A calm draft, a gateway failure and a rejected rewrite all cost nothing.
 */
export interface AiAllowance {
  /** May one more rewrite be attempted? Asked only for a draft worth cooling. */
  canSpend(): Promise<boolean>;
  /**
   * Record one adopted rewrite. `false` means the allowance ran out in between
   * — a concurrent request took the last one — and the rewrite must not be used.
   */
  spend(): Promise<boolean>;
}

interface GeminiConfig {
  base: string;
  apiKey: string;
  model: string;
}

function geminiConfig(env: Env): GeminiConfig | null {
  const base = env.AI_GATEWAY_BASE_URL;
  const apiKey = env.GEMINI_API_KEY;
  const model = env.GEMINI_MODEL;
  return base && apiKey && model ? { base, apiKey, model } : null;
}

/**
 * Whether this instance has AI softening at all. False ⇒ `useAi` is inert, no
 * quota is read or written, and the app is told there is no button to draw —
 * no feature, rather than a broken one.
 */
export function aiConfigured(env: Env): boolean {
  return geminiConfig(env) !== null;
}

/**
 * Accept the model's rewrite only if it is a genuine improvement on the rules
 * output. Anything else and we keep the rules result.
 *
 * Also re-run on a soften token's text at publish time. The token proves this
 * Worker produced it; re-checking costs nothing and means a lexicon change
 * between the button and the publish cannot let a now-hotter text through.
 */
export function acceptModelRewrite(baseline: SoftenResult, rewritten: string): SoftenResult | null {
  const text = rewritten.trim();
  if (!text || text.length > POST_MAX_LENGTH) return null;

  const residualHeat = analyzeHeat(text);
  if (residualHeat.score > baseline.residualHeat.score) return null;

  return {
    original: baseline.original,
    text,
    // The model rewrites whole sentences, so there is no from/to pair to point
    // at. We report the one change we can describe honestly.
    changes:
      text === baseline.original
        ? []
        : [{ from: baseline.original, to: text, reason: 'hostility' as const }],
    heat: baseline.heat,
    residualHeat,
    engine: 'gemini-flash',
  };
}

export function softenerFor(env: Env, allowance: AiAllowance): Softener {
  const config = geminiConfig(env);
  // No Gemini ⇒ the allowance is never consulted, so no quota row is read or
  // written (invariant B5).
  if (!config) return rulesSoftener;

  return {
    async soften(text) {
      const baseline = softenWithRules(text);
      // Nothing to cool down — do not spend a model call on it, or the quota.
      if (baseline.heat.level === 'calm') return baseline;
      if (!(await allowance.canSpend())) return baseline;

      let rewritten: string | null;
      try {
        rewritten = await geminiRewrite({ ...config, text });
      } catch {
        // The gateway being down must never block posting, and is not charged.
        return baseline;
      }
      if (!rewritten) return baseline;

      const accepted = acceptModelRewrite(baseline, rewritten);
      // Rejected: the author gets the rules version, exactly as if they had no
      // quota — so charging for it would be charging for nothing.
      if (!accepted) return baseline;
      // Lost the race for the last one: the rules result, uncharged.
      if (!(await allowance.spend())) return baseline;
      return accepted;
    },
  };
}

export { rulesSoftener };
