import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import exportRecord from "./artifacts/bge-small-zh-v1.5-int8/export-record.json";
import manifestJson from "./artifacts/bge-small-zh-v1.5-int8/manifest.json";
import tokenizerReference from "./artifacts/bge-small-zh-v1.5-int8/tokenizer-reference.json";
import goldenFixtures from "./fixtures/golden-pairs.json";
import { parseEmbeddingArtifactManifest } from "./manifest";
import { sha256Hex } from "./sha256";

const artifactDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "artifacts/bge-small-zh-v1.5-int8",
);
const repositoryRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

function measuredPath(path: string): { byteSize: number; sha256: string } {
  return {
    byteSize: statSync(path).size,
    sha256: sha256Hex(new Uint8Array(readFileSync(path))),
  };
}

function measuredFile(fileName: string): { byteSize: number; sha256: string } {
  return measuredPath(join(artifactDirectory, fileName));
}

test("published model bundle bytes match every manifest and export-record measurement", () => {
  const manifest = parseEmbeddingArtifactManifest(manifestJson);
  expect(manifest.buildStatus).toBe("ready");
  if (manifest.buildStatus !== "ready")
    throw new Error("Published artifact is not ready");

  const model = measuredFile(manifest.artifact.file);
  const vocabulary = measuredFile(manifest.tokenizer.vocabularyFile);
  const config = measuredFile(manifest.tokenizer.configFile);
  const reducedOps = measuredFile(manifest.export.reducedRuntime.configFile);
  const reference = measuredFile("tokenizer-reference.json");
  const golden = measuredPath(
    join(artifactDirectory, "../../fixtures/golden-pairs.json"),
  );
  const tokenizerCorpus = measuredPath(
    join(artifactDirectory, "../../fixtures/tokenizer-corpus.json"),
  );
  const requirements = measuredPath(
    join(repositoryRoot, manifest.export.requirements),
  );
  const script = measuredPath(join(repositoryRoot, manifest.export.script));

  expect(model).toEqual({
    byteSize: manifest.artifact.byteSize,
    sha256: manifest.artifact.sha256,
  });
  expect(vocabulary).toEqual({
    byteSize: manifest.tokenizer.vocabularyByteSize,
    sha256: manifest.tokenizer.vocabularySha256,
  });
  expect(config).toEqual({
    byteSize: manifest.tokenizer.configByteSize,
    sha256: manifest.tokenizer.configSha256,
  });
  expect(reducedOps).toEqual({
    byteSize: manifest.export.reducedRuntime.byteSize,
    sha256: manifest.export.reducedRuntime.sha256,
  });
  expect(requirements.sha256).toBe(manifest.export.requirementsSha256);
  expect(script.sha256).toBe(manifest.export.scriptSha256);
  expect(reference.sha256).toBe(exportRecord.observed.tokenizerReferenceSha256);
  expect(tokenizerReference.caseCount).toBe(
    exportRecord.observed.tokenizerReferenceCaseCount,
  );
  expect(golden.sha256).toBe(exportRecord.fixtureInputs.goldenSha256);
  expect(tokenizerCorpus.sha256).toBe(
    exportRecord.fixtureInputs.tokenizerCorpusSha256,
  );

  const installedBytes = model.byteSize + vocabulary.byteSize + config.byteSize;
  expect(installedBytes).toBe(manifest.gate.measuredInstallBytes);
  expect(exportRecord.observed).toMatchObject({
    artifactByteSize: model.byteSize,
    artifactSha256: model.sha256,
    goldenHardNegativePairCount: 60,
    goldenPairCount: goldenFixtures.pairs.length,
    installByteSize: installedBytes,
    reducedOpsConfigByteSize: reducedOps.byteSize,
    reducedOpsConfigSha256: reducedOps.sha256,
    tokenizerConfigSha256: config.sha256,
    vocabularySha256: vocabulary.sha256,
  });
  expect(manifestJson.gate.goldenPairwise).toMatchObject({
    agreement: exportRecord.observed.goldenAgreement,
    failedPairIds: exportRecord.observed.goldenFailedPairIds,
    hardNegativeAgreedPairs:
      exportRecord.observed.goldenHardNegativeAgreedPairs,
    hardNegativePairCount: exportRecord.observed.goldenHardNegativePairCount,
    pairCount: exportRecord.observed.goldenPairCount,
    passes: true,
    wilsonLower: exportRecord.observed.goldenWilsonLower,
  });
  expect(exportRecord.artifactProvenance).toMatchObject({
    outputOrtSha256: model.sha256,
    sourceMode: "reused_quantized_onnx",
  });
  expect(exportRecord.artifactProvenance.quantizedOnnxSha256).toMatch(
    /^[a-f0-9]{64}$/,
  );
  expect(exportRecord.status).toBe("passed");
});
