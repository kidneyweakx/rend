import { feedModeAt, type AvoidRule, type Cup, type Post } from "@repo/core";
import { useEffect, useState } from "react";
import {
  CANDIDATE_WINDOW_MS,
  localProfileKey,
  openAlgorithmDatabase,
  readCandidates,
} from "../algorithm";
import { prefs } from "../storage";
import { createMobileEmbeddingAdapter } from "../ml/mobile";
import { runLocalPipeline } from "../feed/local-pipeline";

export type CupPreviewState =
  | { kind: "loading"; posts: Post[] }
  | { kind: "ready"; posts: Post[]; fallbackReason: string | null }
  | { kind: "error"; posts: Post[] };

/** Re-rank real reservoir rows for a draft without consuming feed history. */
export function useCupPreview(
  cup: Cup,
  avoids: readonly AvoidRule[],
): CupPreviewState {
  const profileKey = localProfileKey(prefs);
  const cupSignature = JSON.stringify(cup);
  const avoidsSignature = JSON.stringify(avoids);
  const [state, setState] = useState<CupPreviewState>({
    kind: "loading",
    posts: [],
  });

  useEffect(() => {
    let cancelled = false;
    let adapter: ReturnType<typeof createMobileEmbeddingAdapter> | null = null;
    setState({ kind: "loading", posts: [] });

    (async () => {
      try {
        const db = await openAlgorithmDatabase();
        adapter = createMobileEmbeddingAdapter({
          database: () => Promise.resolve(db),
          profileKey,
        });
        if (cancelled) {
          await adapter.release();
          return;
        }
        const needsSemanticModel =
          cup.toppings.some((topping) => topping.kind === "semantic") ||
          avoids.some((avoid) => avoid.kind === "semantic");
        if (needsSemanticModel) await adapter.initialize();
        if (cancelled) return;
        const entries = await readCandidates(db, profileKey, {
          cupId: cup.id,
          limit: 500,
          now: Date.now(),
          windowMs: CANDIDATE_WINDOW_MS,
        });
        const result = await runLocalPipeline(entries, cup, {
          avoids,
          embeddingAdapter: adapter,
          limit: 5,
          mode: feedModeAt(new Date()),
          now: Date.now(),
        });
        if (cancelled) return;
        setState({
          kind: "ready",
          posts: result.ranked,
          fallbackReason:
            result.fallback.kind === "rules" ? result.fallback.reason : null,
        });
      } catch {
        if (!cancelled) setState({ kind: "error", posts: [] });
      }
    })();

    return () => {
      cancelled = true;
      void adapter?.release().catch(() => undefined);
    };
  }, [avoidsSignature, cupSignature, profileKey]);

  return state;
}
