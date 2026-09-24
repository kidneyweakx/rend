// 「用 AI 再軟一次」 (spec §3.3): the preview is what gets stored. A rewrite is
// only good for the exact draft it was made from; any edit drops it and the
// token with it. The button exists only where the server says AI does, only for
// warm drafts, and running out never blocks publishing.

import { describe, expect, test } from 'bun:test';
import {
  SOFTEN_TOKEN_TTL_MS,
  soften,
  type AiQuota,
  type HeatReport,
  type SoftenResponse,
} from '@repo/core';
import {
  REWRITE_EXPIRY_MARGIN_MS,
  aiButtonState,
  aiRewriteReducer,
  initialAiRewriteState,
  publishToken,
  rewriteForDraft,
  rewriteFromResponse,
  type AiButtonInput,
  type AiRewriteState,
} from './ai-rewrite';

const NOW = 1_800_000_000_000;
const DRAFT = '這家店到底在排什麼？吃起來超難吃根本盤子！！！';
const CALM: HeatReport = { score: 0, level: 'calm', signals: [] };

const FREE: AiQuota = { limit: 5, used: 2, remaining: 3, resetsAt: NOW + 86_400_000 };
const SUBSCRIBER: AiQuota = { limit: null, used: 9, remaining: null, resetsAt: NOW + 86_400_000 };
const EMPTY: AiQuota = { limit: 5, used: 5, remaining: 0, resetsAt: NOW + 86_400_000 };

function aiResponse(original = DRAFT, overrides: Partial<SoftenResponse> = {}): SoftenResponse {
  return {
    original,
    text: '這家店人很多，可能不太合我胃口～',
    changes: [{ from: '超難吃', to: '不太合我胃口', reason: 'hostility' }],
    heat: { score: 0.3, level: 'warm', signals: [] },
    residualHeat: CALM,
    engine: 'gemini-flash',
    token: 'exp.rewrite.hmac',
    quota: { ...FREE, used: 3, remaining: 2 },
    ...overrides,
  };
}

function rulesResponse(original = DRAFT): SoftenResponse {
  const { token: _token, ...rest } = aiResponse(original, { engine: 'rules' });
  return { ...rest, text: soften(original).text, quota: FREE };
}

function afterPress(draft = DRAFT, response = aiResponse(draft)): AiRewriteState {
  const requested = aiRewriteReducer(initialAiRewriteState(FREE), { type: 'requested', draft });
  return aiRewriteReducer(requested, {
    type: 'responded',
    draft,
    currentDraft: draft,
    response,
    receivedAt: NOW,
  });
}

describe('rewriteFromResponse', () => {
  test('an adopted model rewrite with a token is a rewrite of this exact draft', () => {
    const rewrite = rewriteFromResponse(DRAFT, aiResponse(), NOW);
    expect(rewrite).not.toBeNull();
    expect(rewrite!.text).toBe('這家店人很多，可能不太合我胃口～');
    expect(rewrite!.token).toBe('exp.rewrite.hmac');
    expect(rewrite!.draft).toBe(DRAFT);
    expect(rewrite!.expiresAt).toBe(NOW + SOFTEN_TOKEN_TTL_MS - REWRITE_EXPIRY_MARGIN_MS);
  });

  test('a rules result is never kept as a rewrite, and never labelled AI', () => {
    expect(rewriteFromResponse(DRAFT, rulesResponse(), NOW)).toBeNull();
  });

  test('a gemini engine without a token is not one either', () => {
    expect(rewriteFromResponse(DRAFT, aiResponse(DRAFT, { token: undefined }), NOW)).toBeNull();
  });

  test('the server trims before softening, so surrounding whitespace still matches', () => {
    const rewrite = rewriteFromResponse(`  ${DRAFT}\n`, aiResponse(DRAFT), NOW);
    expect(rewrite?.draft).toBe(`  ${DRAFT}\n`);
  });

  test('a response for some other text is refused', () => {
    expect(rewriteFromResponse(DRAFT, aiResponse('別的草稿'), NOW)).toBeNull();
  });
});

describe('any edit invalidates the rewrite', () => {
  test('pressing the button shows the exact returned text for that draft', () => {
    const state = afterPress();
    expect(rewriteForDraft(state.rewrite, DRAFT)?.text).toBe('這家店人很多，可能不太合我胃口～');
    expect(state.notice).toBeNull();
    // The quota moves by what this very call spent.
    expect(state.quota?.remaining).toBe(2);
  });

  test('one more character drops the rewrite and its token', () => {
    const edited = aiRewriteReducer(afterPress(), { type: 'edited', draft: `${DRAFT}啊` });
    expect(edited.rewrite).toBeNull();
    expect(publishToken(edited.rewrite, `${DRAFT}啊`, NOW).kind).toBe('none');
  });

  test('whitespace-only edits count as edits too', () => {
    const edited = aiRewriteReducer(afterPress(), { type: 'edited', draft: `${DRAFT} ` });
    expect(edited.rewrite).toBeNull();
  });

  test('typing it back does not resurrect a dropped token', () => {
    const edited = aiRewriteReducer(afterPress(), { type: 'edited', draft: `${DRAFT}啊` });
    const back = aiRewriteReducer(edited, { type: 'edited', draft: DRAFT });
    expect(back.rewrite).toBeNull();
    expect(publishToken(back.rewrite, DRAFT, NOW).kind).toBe('none');
  });

  test('an unchanged draft keeps the rewrite (and the same state object)', () => {
    const state = afterPress();
    expect(aiRewriteReducer(state, { type: 'edited', draft: DRAFT })).toBe(state);
  });

  test('even without an edit event, a different draft previews the rules result', () => {
    expect(rewriteForDraft(afterPress().rewrite, `${DRAFT}啊`)).toBeNull();
  });

  test('a response for a draft edited while waiting is discarded, but the quota still updates', () => {
    const requested = aiRewriteReducer(initialAiRewriteState(FREE), {
      type: 'requested',
      draft: DRAFT,
    });
    const responded = aiRewriteReducer(requested, {
      type: 'responded',
      draft: DRAFT,
      currentDraft: `${DRAFT}啊`,
      response: aiResponse(),
      receivedAt: NOW,
    });
    expect(responded.rewrite).toBeNull();
    expect(responded.pending).toBeNull();
    expect(responded.notice).toBeNull();
    expect(responded.quota?.remaining).toBe(2);
  });

  test('a stale response is ignored once a newer request is in flight', () => {
    const first = aiRewriteReducer(initialAiRewriteState(FREE), { type: 'requested', draft: 'a' });
    const second = aiRewriteReducer(first, { type: 'requested', draft: DRAFT });
    const late = aiRewriteReducer(second, {
      type: 'responded',
      draft: 'a',
      currentDraft: DRAFT,
      response: aiResponse('a'),
      receivedAt: NOW,
    });
    expect(late).toBe(second);
  });
});

describe('when the AI does not produce a rewrite', () => {
  test('a rules answer keeps the rules preview and says so', () => {
    const state = afterPress(DRAFT, rulesResponse());
    expect(state.rewrite).toBeNull();
    expect(state.notice).toBe('kept_rules');
    expect(publishToken(state.rewrite, DRAFT, NOW).kind).toBe('none');
  });

  test('a failed request keeps the rules preview and says so', () => {
    const requested = aiRewriteReducer(initialAiRewriteState(FREE), {
      type: 'requested',
      draft: DRAFT,
    });
    const failed = aiRewriteReducer(requested, { type: 'failed', draft: DRAFT });
    expect(failed.rewrite).toBeNull();
    expect(failed.pending).toBeNull();
    expect(failed.notice).toBe('failed');
  });

  test('an answer without quota means the instance has no AI: the button goes away', () => {
    const state = afterPress(DRAFT, { ...rulesResponse(), quota: undefined });
    expect(state.quota).toBeNull();
  });

  test('editing clears the notice', () => {
    const state = afterPress(DRAFT, rulesResponse());
    expect(aiRewriteReducer(state, { type: 'edited', draft: `${DRAFT}啊` }).notice).toBeNull();
  });
});

describe('publishToken', () => {
  test('publishing the rewritten draft sends its token', () => {
    const state = afterPress();
    expect(publishToken(state.rewrite, DRAFT, NOW + 60_000)).toEqual({
      kind: 'token',
      token: 'exp.rewrite.hmac',
    });
  });

  test('no rewrite ⇒ no token: the post is the rules result', () => {
    expect(publishToken(null, DRAFT, NOW)).toEqual({ kind: 'none' });
  });

  test('a lapsed token is not sent — the screen flips back before publishing', () => {
    const state = afterPress();
    const at = state.rewrite!.expiresAt;
    expect(publishToken(state.rewrite, DRAFT, at)).toEqual({ kind: 'expired' });

    const expired = aiRewriteReducer(state, { type: 'expired' });
    expect(expired.rewrite).toBeNull();
    expect(expired.notice).toBe('expired');
    expect(publishToken(expired.rewrite, DRAFT, at)).toEqual({ kind: 'none' });
  });

  test('the device stops offering a token before the server stops honouring it', () => {
    const state = afterPress();
    expect(state.rewrite!.expiresAt).toBeLessThan(NOW + SOFTEN_TOKEN_TTL_MS);
  });
});

describe('aiButtonState', () => {
  const base: AiButtonInput = {
    quota: FREE,
    heatLevel: 'warm',
    hasText: true,
    overLimit: false,
    applied: false,
    now: NOW,
  };

  test('warm draft, free account: drawn with the remaining count', () => {
    expect(aiButtonState(base)).toEqual({ kind: 'ready', remaining: 3 });
  });

  test('subscriber: drawn without a count', () => {
    expect(aiButtonState({ ...base, quota: SUBSCRIBER })).toEqual({
      kind: 'ready',
      remaining: null,
    });
  });

  test('no quota from the server ⇒ no AI here ⇒ no button (not a disabled one)', () => {
    expect(aiButtonState({ ...base, quota: null })).toEqual({ kind: 'hidden' });
  });

  test('a quota from a month that has ended is not trusted', () => {
    expect(aiButtonState({ ...base, quota: { ...EMPTY, resetsAt: NOW } })).toEqual({
      kind: 'hidden',
    });
  });

  test('calm drafts have nothing to cool', () => {
    expect(aiButtonState({ ...base, heatLevel: 'calm' })).toEqual({ kind: 'hidden' });
  });

  test('hot drafts get no AI button: 「算了啦」 is still the only way out (rule 2)', () => {
    expect(aiButtonState({ ...base, heatLevel: 'hot' })).toEqual({ kind: 'hidden' });
    expect(aiButtonState({ ...base, heatLevel: 'hot', quota: SUBSCRIBER })).toEqual({
      kind: 'hidden',
    });
  });

  test('empty, over-limit, or already rewritten drafts: hidden', () => {
    expect(aiButtonState({ ...base, hasText: false })).toEqual({ kind: 'hidden' });
    expect(aiButtonState({ ...base, overLimit: true })).toEqual({ kind: 'hidden' });
    expect(aiButtonState({ ...base, applied: true })).toEqual({ kind: 'hidden' });
  });

  test('used up: drawn disabled with when it resets', () => {
    expect(aiButtonState({ ...base, quota: EMPTY })).toEqual({
      kind: 'exhausted',
      resetsAt: EMPTY.resetsAt,
    });
  });
});
