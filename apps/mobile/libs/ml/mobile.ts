import type { AlgorithmDatabase } from "../algorithm/types";
import { VerifiedArtifactProvider } from "./artifact-provider";
import { EmbeddingAdapter } from "./embedding-adapter";
import { ExpoArtifactFileStore } from "./expo-artifact-store";
import { embeddingArtifactManifest } from "./manifest";
import { MobileTokenizerProvider } from "./mobile-tokenizer";
import { OrtEmbeddingRuntime } from "./ort-runtime";
import { SqliteEmbeddingCache } from "./sqlite-embedding-cache";
import type { ArtifactProvider } from "./types";

export interface MobileEmbeddingOptions {
  /**
   * `openAlgorithmDatabase` from `libs/algorithm`, passed rather than imported
   * so this factory stays free of module-load side effects.
   */
  database: () => Promise<AlgorithmDatabase>;
  /** `localProfileKey(prefs)`. Embeddings are partitioned by profile (§6.1). */
  profileKey: string;
}

const unbuiltArtifactProvider: ArtifactProvider = {
  async prepare() {
    return { detail: "manifest_unbuilt", kind: "artifact_missing" };
  },
};

/**
 * Construction performs no file, SQLite, tokenizer, or ORT work. Feed callers
 * render their cached/rules result first, then call `initialize()` from a
 * post-paint effect. Until that resolves every embed call returns rules fallback.
 */
export function createMobileEmbeddingAdapter(
  options: MobileEmbeddingOptions,
): EmbeddingAdapter {
  const manifest = embeddingArtifactManifest;
  if (manifest.buildStatus !== "ready") {
    return new EmbeddingAdapter({
      artifactProvider: unbuiltArtifactProvider,
      cache: new SqliteEmbeddingCache(options),
      manifest,
      runtime: new OrtEmbeddingRuntime(),
      tokenizer: {
        encodeBatch() {
          throw new Error("Unbuilt tokenizer cannot encode");
        },
        modelVersion: manifest.model.version,
        version: manifest.tokenizer.version,
      },
    });
  }

  return new EmbeddingAdapter({
    artifactProvider: new VerifiedArtifactProvider(
      new ExpoArtifactFileStore(manifest),
    ),
    cache: new SqliteEmbeddingCache(options),
    manifest,
    runtime: new OrtEmbeddingRuntime(),
    tokenizer: new MobileTokenizerProvider(manifest),
  });
}
