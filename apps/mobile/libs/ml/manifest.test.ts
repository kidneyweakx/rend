import { describe, expect, test } from "bun:test";
import publishedManifestJson from "./artifacts/bge-small-zh-v1.5-int8/manifest.json";
import { parseEmbeddingArtifactManifest } from "./manifest";
import { readyManifest } from "./test-helpers";

describe("embedding artifact manifest", () => {
  test("keeps unavailable measurements explicitly null until real artifact bytes exist", () => {
    const manifest = parseEmbeddingArtifactManifest({
      ...readyManifest,
      artifact: { ...readyManifest.artifact, byteSize: null, sha256: null },
      buildStatus: "unbuilt",
      export: {
        ...readyManifest.export,
        reducedRuntime: {
          ...readyManifest.export.reducedRuntime,
          byteSize: null,
          sha256: null,
        },
      },
      gate: {
        ...readyManifest.gate,
        measuredInstallBytes: null,
        passesInstallBudget: null,
      },
      tokenizer: {
        ...readyManifest.tokenizer,
        configByteSize: null,
        configSha256: null,
        vocabularyByteSize: null,
        vocabularySha256: null,
      },
      toolchain: {},
    });

    expect(manifest.buildStatus).toBe("unbuilt");
    if (manifest.buildStatus === "unbuilt") {
      expect(manifest.artifact.sha256).toBeNull();
      expect(manifest.artifact.byteSize).toBeNull();
      expect(manifest.gate.measuredInstallBytes).toBeNull();
      expect(manifest.gate.passesInstallBudget).toBeNull();
    }
  });

  test("accepts a complete generated manifest", () => {
    expect(parseEmbeddingArtifactManifest(readyManifest)).toEqual(
      readyManifest,
    );
    expect(
      parseEmbeddingArtifactManifest(publishedManifestJson).buildStatus,
    ).toBe("ready");
  });

  test("rejects a plausible-looking ready manifest without a SHA-256", () => {
    expect(() =>
      parseEmbeddingArtifactManifest({
        ...readyManifest,
        artifact: { ...readyManifest.artifact, sha256: null },
      }),
    ).toThrow();
  });
});
