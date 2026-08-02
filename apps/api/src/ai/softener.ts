// The seam where Gemini Flash lands.
//
// Today `softenerFor()` returns the deterministic rule softener from @repo/core.
// When AI_GATEWAY_BASE_URL and GEMINI_API_KEY are both set it returns the Gemini
// Flash softener instead, routed through Cloudflare AI Gateway.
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
 * Accept the model's rewrite only if it is a genuine improvement on the rules
 * output. Anything else and we keep the rules result.
 */
function acceptModelRewrite(baseline: SoftenResult, rewritten: string): SoftenResult | null {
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

export function softenerFor(env: Env): Softener {
  const base = env.AI_GATEWAY_BASE_URL;
  const apiKey = env.GEMINI_API_KEY;
  const model = env.GEMINI_MODEL;

  if (!base || !apiKey || !model) return rulesSoftener;

  return {
    async soften(text) {
      const baseline = softenWithRules(text);
      // Nothing to cool down — do not spend a model call on it.
      if (baseline.heat.level === 'calm') return baseline;

      try {
        const rewritten = await geminiRewrite({ base, apiKey, model, text });
        if (!rewritten) return baseline;
        return acceptModelRewrite(baseline, rewritten) ?? baseline;
      } catch {
        // The gateway being down must never block posting.
        return baseline;
      }
    },
  };
}

export { rulesSoftener };
