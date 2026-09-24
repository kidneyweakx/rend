// The compose screen's 「用 AI 再軟一次」, wired to the server.
//
// One reducer (rule 9) around the pure state in `ai-rewrite.ts`. The quota is
// seeded synchronously from the last answer so the button can be on the first
// frame (rule 10), then asked for once per compose session.

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { softenDraft } from '../api/xrend';
import {
  aiRewriteReducer,
  initialAiRewriteState,
  publishToken,
  rewriteForDraft,
  type AiRewrite,
  type AiRewriteState,
  type PublishToken,
} from './ai-rewrite';
import { readAiQuotaSync, rememberAiQuota } from './store';

export interface UseAiRewrite {
  state: AiRewriteState;
  /** This draft's AI rewrite, or null for the rules preview. */
  rewrite: AiRewrite | null;
  pending: boolean;
  /** Call from the input's change handler, with the new text. */
  edited(next: string): void;
  /** The button. */
  request(): void;
  /**
   * What to send with the post. On `expired` the preview has already been
   * flipped back to rules and a notice raised — do not publish this time.
   */
  tokenForPublish(): PublishToken;
  reset(): void;
}

export function useAiRewrite(draft: string, userId: string | null): UseAiRewrite {
  const [state, dispatch] = useReducer(aiRewriteReducer, userId, (id) =>
    initialAiRewriteState(readAiQuotaSync(id))
  );

  // Read when a response lands, which is after the render that closed over it.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const inFlight = useRef<AbortController | null>(null);

  // Ask whether this instance has AI softening, and how much is left. A rules
  // soften of the empty string: it spends nothing, sends none of the draft, and
  // `quota` on the answer is the server's own statement of both. Silent — the
  // cached answer is already on screen, and offline simply keeps it.
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    softenDraft('', { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const quota = response.quota ?? null;
        rememberAiQuota(userId, quota);
        dispatch({ type: 'quota', quota });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [userId]);

  useEffect(() => () => inFlight.current?.abort(), []);

  const edited = useCallback((next: string) => {
    dispatch({ type: 'edited', draft: next });
  }, []);

  const request = useCallback(() => {
    if (!userId) return;
    const requested = draftRef.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    dispatch({ type: 'requested', draft: requested });

    softenDraft(requested, { useAi: true, signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        rememberAiQuota(userId, response.quota ?? null);
        dispatch({
          type: 'responded',
          draft: requested,
          currentDraft: draftRef.current,
          response,
          receivedAt: Date.now(),
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) dispatch({ type: 'failed', draft: requested });
      });
  }, [userId]);

  const tokenForPublish = useCallback((): PublishToken => {
    const result = publishToken(state.rewrite, draftRef.current, Date.now());
    if (result.kind === 'expired') dispatch({ type: 'expired' });
    return result;
  }, [state.rewrite]);

  const reset = useCallback(() => {
    inFlight.current?.abort();
    dispatch({ type: 'reset' });
  }, []);

  return {
    state,
    rewrite: rewriteForDraft(state.rewrite, draft),
    pending: state.pending !== null && state.pending === draft,
    edited,
    request,
    tokenForPublish,
    reset,
  };
}
