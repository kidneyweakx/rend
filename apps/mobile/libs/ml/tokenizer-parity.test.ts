import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import manifestJson from "./artifacts/bge-small-zh-v1.5-int8/manifest.json";
import referenceJson from "./artifacts/bge-small-zh-v1.5-int8/tokenizer-reference.json";
import goldenFixtures from "./fixtures/golden-pairs.json";
import tokenizerCorpus from "./fixtures/tokenizer-corpus.json";
import { parseEmbeddingArtifactManifest } from "./manifest";
import { sha256Hex } from "./sha256";
import { BertWordPieceTokenizer, type BertTokenizerConfig } from "./tokenizer";
import type { EmbeddingRole } from "./types";

interface ReadyReference {
  buildStatus: "ready";
  caseCount: number;
  cases: Array<{
    attentionMask: number[];
    id: string;
    inputIds: number[];
    role: EmbeddingRole;
    text: string;
    tokenTypeIds: number[];
  }>;
  maxInputTokens: number;
  modelRevision: string;
  modelVersion: string;
  queryInstruction: string;
  tokenizerVersion: string;
  vocabularySha256: string;
}

const manifest = parseEmbeddingArtifactManifest(manifestJson);
const runParity = manifest.buildStatus === "ready" ? test : test.skip;
const fixtureDirectory = dirname(fileURLToPath(import.meta.url));

runParity(
  "matches literal Python/Hugging Face token ids across the checked-in corpus",
  () => {
    expect(referenceJson.buildStatus).toBe("ready");
    const reference = referenceJson as unknown as ReadyReference;
    const artifactDirectory = join(
      fixtureDirectory,
      "artifacts/bge-small-zh-v1.5-int8",
    );
    const vocabularyBytes = new Uint8Array(
      readFileSync(join(artifactDirectory, manifest.tokenizer.vocabularyFile)),
    );
    const config = JSON.parse(
      readFileSync(
        join(artifactDirectory, manifest.tokenizer.configFile),
        "utf8",
      ),
    ) as BertTokenizerConfig;
    const tokenizer = new BertWordPieceTokenizer(
      new TextDecoder().decode(vocabularyBytes),
      config,
      {
        modelVersion: manifest.model.version,
        queryInstruction: manifest.tokenizer.queryInstruction,
        version: manifest.tokenizer.version,
      },
    );

    expect(reference.modelRevision).toBe(manifest.model.sourceRevision);
    expect(reference.modelVersion).toBe(manifest.model.version);
    expect(reference.tokenizerVersion).toBe(manifest.tokenizer.version);
    expect(reference.queryInstruction).toBe(
      manifest.tokenizer.queryInstruction,
    );
    expect(reference.maxInputTokens).toBe(
      manifest.tokenizer.truncation.maxInputTokens,
    );
    expect(reference.vocabularySha256).toBe(
      manifest.tokenizer.vocabularySha256 ?? "",
    );
    expect(sha256Hex(vocabularyBytes)).toBe(
      manifest.tokenizer.vocabularySha256 ?? "",
    );
    expect(reference.caseCount).toBe(reference.cases.length);

    const expectedCases = [
      ...tokenizerCorpus.cases,
      ...goldenFixtures.pairs.flatMap((pair) => [
        { role: "query" as const, text: pair.anchor },
        { role: "document" as const, text: pair.positive },
        { role: "document" as const, text: pair.negative },
      ]),
    ];
    const referenceKeys = new Set(
      reference.cases.map((fixture) => `${fixture.role}\u0000${fixture.text}`),
    );
    for (const expected of expectedCases) {
      expect(referenceKeys.has(`${expected.role}\u0000${expected.text}`)).toBe(
        true,
      );
    }

    for (const fixture of reference.cases) {
      expect(tokenizer.encode(fixture.text, fixture.role), fixture.id).toEqual({
        attentionMask: fixture.attentionMask,
        inputIds: fixture.inputIds,
        tokenTypeIds: fixture.tokenTypeIds,
      });
    }
  },
);
