import type { ArtifactRole } from "./artifact-provider";

export interface BundledAssetLike {
  readonly uri: string;
  localUri: string | null;
  downloadAsync(): Promise<unknown>;
}

/**
 * These static requires are the only source of model/tokenizer bytes. Metro can
 * bundle them, but runtime code cannot substitute a URL or download a model.
 * The exporter must create both files before a native benchmark build is made.
 */
export function bundledArtifactModule(
  role: Exclude<ArtifactRole, "tokenizerConfig">,
): number {
  switch (role) {
    case "model":
      return require("./artifacts/bge-small-zh-v1.5-int8/model.int8.ort") as number;
    case "vocabulary":
      return require("./artifacts/bge-small-zh-v1.5-int8/vocab.txt") as number;
  }
}

export function assertBundledAssetUri(uri: string): void {
  if (uri.length === 0 || /^https?:\/\//i.test(uri)) {
    throw new Error(
      "Embedding artifacts cannot be materialized from a remote URL",
    );
  }
}

/**
 * Resolve a Metro asset without rejecting a valid local URI just because its
 * metadata URI is remote. Standalone builds can expose either form depending
 * on whether Expo's asset cache has already registered the file.
 */
export async function resolveBundledAssetUri(
  asset: BundledAssetLike,
): Promise<string> {
  if (asset.localUri) {
    assertBundledAssetUri(asset.localUri);
    return asset.localUri;
  }

  assertBundledAssetUri(asset.uri);
  if (/^file:\/\//i.test(asset.uri) || asset.uri.startsWith("/")) {
    return asset.uri;
  }

  await asset.downloadAsync();
  const localUri = asset.localUri;
  if (!localUri) {
    throw new Error("Bundled embedding asset has no local file URI");
  }
  assertBundledAssetUri(localUri);
  return localUri;
}
