// 「用 AI 再軟一次」 — the compose screen's AI button, as pure state (spec §3.3).
//
// The promise this protects: the compose preview is what gets stored. The live
// preview is always the local rules engine. The AI rewrite is something the
// author asks for, once, with the button; the server hands back the exact text
// it would store plus a token vouching for it, and publishing sends the token.
//
// So a rewrite is only ever good for the precise draft it was made from. Any
// edit — one character — drops it and the preview goes back to the rules
// result, because a token minted for other text would be ignored by the server
// and the post stored as rules while the screen still showed the AI version.
//
// Nothing in here imports React Native, so all of it is testable under bun.

import {
  SOFTEN_TOKEN_TTL_MS,
  type AiQuota,
  type HeatReport,
  type SoftenResponse,
} from '@repo/core';

/**
 * Stop offering a token a little before the server stops honouring it.
 *
 * The device clock and the request's time in flight both eat into the 15
 * minutes; a token that expires on the way to the server is published as rules
 * after the screen promised AI. Half a minute is generous for both.
 */
export const REWRITE_EXPIRY_MARGIN_MS = 30_000;

/** An adopted AI rewrite of one exact draft, with the token that vouches for it. */
export interface AiRewrite {
  /** The draft exactly as it was in the input when the button was pressed. */
  draft: string;
  /** Exactly what the server will store if the token is sent. */
  text: string;
  changes: SoftenResponse['changes'];
  residualHeat: HeatReport;
  token: string;
  /** Device-clock instant after which the token is no longer offered. */
  expiresAt: number;
}

/** Why the preview is not (or no longer) an AI rewrite, when the author just asked for one. */
export type AiNotice =
  /** The server answered with the rules result: gateway down, rewrite rejected, quota raced. */
  | 'kept_rules'
  /** The request did not get an answer. The rules preview is still what will be stored. */
  | 'failed'
  /** The token ran out before publishing. The screen now shows what will actually be stored. */
  | 'expired';

export interface AiRewriteState {
  /**
   * This month's AI quota as the server last reported it, or `null` when there
   * is no AI softening here — or we do not know yet. Both mean "no button":
   * drawing one that turns out not to exist would be worse than drawing it late.
   */
  quota: AiQuota | null;
  rewrite: AiRewrite | null;
  /** The draft a request is in flight for, if any. */
  pending: string | null;
  notice: AiNotice | null;
}

export type AiRewriteAction =
  | { type: 'quota'; quota: AiQuota | null }
  | { type: 'edited'; draft: string }
  | { type: 'requested'; draft: string }
  | {
      type: 'responded';
      /** The draft the request was made for. */
      draft: string;
      /** The draft in the input now — it may have changed while waiting. */
      currentDraft: string;
      response: SoftenResponse;
      receivedAt: number;
    }
  | { type: 'failed'; draft: string }
  | { type: 'expired' }
  | { type: 'reset' };

export function initialAiRewriteState(quota: AiQuota | null): AiRewriteState {
  return { quota, rewrite: null, pending: null, notice: null };
}

/**
 * The rewrite a response carries for `draft`, or null.
 *
 * Only an adopted model rewrite — `engine: 'gemini-flash'` *and* a token — is
 * one. A rules result comes back without a token, and there is nothing to keep:
 * publishing recomputes exactly that. The server trims before softening, so the
 * response's `original` is compared against the trimmed draft.
 */
export function rewriteFromResponse(
  draft: string,
  response: SoftenResponse,
  receivedAt: number
): AiRewrite | null {
  if (response.engine !== 'gemini-flash' || !response.token) return null;
  if (response.original !== draft.trim()) return null;
  return {
    draft,
    text: response.text,
    changes: response.changes,
    residualHeat: response.residualHeat,
    token: response.token,
    expiresAt: receivedAt + SOFTEN_TOKEN_TTL_MS - REWRITE_EXPIRY_MARGIN_MS,
  };
}

export function aiRewriteReducer(state: AiRewriteState, action: AiRewriteAction): AiRewriteState {
  switch (action.type) {
    case 'quota':
      return { ...state, quota: action.quota };

    case 'edited': {
      // Any edit to the draft invalidates the rewrite. Not "a meaningful
      // edit": the token covers the exact text, and so does the promise.
      const keep = state.rewrite !== null && state.rewrite.draft === action.draft;
      if (keep && state.notice === null) return state;
      return { ...state, rewrite: keep ? state.rewrite : null, notice: null };
    }

    case 'requested':
      return { ...state, pending: action.draft, rewrite: null, notice: null };

    case 'responded': {
      // Superseded by a newer request — its own response will land.
      if (state.pending !== null && state.pending !== action.draft) return state;
      // The quota moves either way: the server reports what this call spent.
      const quota = action.response.quota ?? null;
      const base = { ...state, quota, pending: null };
      // Edited while waiting. The rewrite is of text that is no longer there,
      // so it is dropped — and there is nothing to tell the author, because the
      // screen already went back to the rules preview when they typed.
      if (action.currentDraft !== action.draft) return { ...base, rewrite: null, notice: null };

      const rewrite = rewriteFromResponse(action.draft, action.response, action.receivedAt);
      return rewrite
        ? { ...base, rewrite, notice: null }
        : { ...base, rewrite: null, notice: 'kept_rules' };
    }

    case 'failed':
      if (state.pending !== action.draft) return state;
      return { ...state, pending: null, notice: 'failed' };

    case 'expired':
      return { ...state, rewrite: null, notice: 'expired' };

    case 'reset':
      return initialAiRewriteState(state.quota);
  }
}

/** The rewrite to preview for `draft`, or null for the rules preview. */
export function rewriteForDraft(rewrite: AiRewrite | null, draft: string): AiRewrite | null {
  return rewrite !== null && rewrite.draft === draft ? rewrite : null;
}

export type PublishToken =
  | { kind: 'none' }
  | { kind: 'token'; token: string }
  /**
   * The screen shows an AI rewrite whose token has run out. Publishing now
   * would store the rules version under an AI preview — so do not publish;
   * flip the preview back and let the author look before pressing again.
   */
  | { kind: 'expired' };

export function publishToken(rewrite: AiRewrite | null, draft: string, now: number): PublishToken {
  const live = rewriteForDraft(rewrite, draft);
  if (!live) return { kind: 'none' };
  if (now >= live.expiresAt) return { kind: 'expired' };
  return { kind: 'token', token: live.token };
}

export type AiButtonState =
  | { kind: 'hidden' }
  /** `remaining: null` is a subscriber — no count is shown. */
  | { kind: 'ready'; remaining: number | null }
  /** Drawn, disabled, with the explanation. Publishing is unaffected. */
  | { kind: 'exhausted'; resetsAt: number };

export interface AiButtonInput {
  quota: AiQuota | null;
  heatLevel: HeatReport['level'];
  /** Anything but whitespace in the draft. */
  hasText: boolean;
  /** Over `POST_MAX_LENGTH` — the server would refuse the request anyway. */
  overLimit: boolean;
  /** The preview is already this draft's AI rewrite. */
  applied: boolean;
  now: number;
}

/**
 * Whether 「用 AI 再軟一次」 is drawn, and how.
 *
 * - **No quota ⇒ no button.** `quota` is absent exactly when the instance has
 *   no AI softening; that is a feature that does not exist here, not one at
 *   zero (spec §3.4). A quota from last month is not trusted either — the
 *   server will send this month's.
 * - **Only for `warm`.** `calm` has nothing to cool, and the server would not
 *   call the model for it. `hot` has no publish button at all — only 「算了啦」
 *   (rule 2) — and a rewrite cannot change that, because the gate reads the
 *   original's heat (invariant B3). Offering the button there would spend the
 *   author's quota on a post that can never be sent.
 * - **Not again for the same draft.** One model call per post.
 */
export function aiButtonState(input: AiButtonInput): AiButtonState {
  const { quota } = input;
  if (quota === null || quota.resetsAt <= input.now) return { kind: 'hidden' };
  if (!input.hasText || input.overLimit || input.applied) return { kind: 'hidden' };
  if (input.heatLevel !== 'warm') return { kind: 'hidden' };

  if (quota.remaining === null) return { kind: 'ready', remaining: null };
  if (quota.remaining > 0) return { kind: 'ready', remaining: quota.remaining };
  return { kind: 'exhausted', resetsAt: quota.resetsAt };
}
