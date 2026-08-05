import type { ReadyEmbeddingArtifactManifest } from "./types";

export const readyManifest: ReadyEmbeddingArtifactManifest = {
  artifact: {
    byteSize: 10,
    file: "model.int8.onnx",
    format: "onnx",
    sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  },
  buildStatus: "ready",
  export: {
    quantization: {
      activationType: "QUInt8",
      format: "QOperator",
      operators: ["Gather", "MatMul"],
      perChannel: true,
      weightType: "QInt8",
    },
    reducedRuntime: {
      byteSize: 123,
      configFile: "required_operators_and_types.config",
      enableTypeReduction: true,
      optimizationStyle: "Fixed",
      sha256: "d".repeat(64),
      targetPlatform: "arm",
    },
    record: "export-record.json",
    requirements: "tools/embedding/requirements.lock",
    requirementsSha256: "e".repeat(64),
    script: "tools/embedding/export_quantize.py",
    scriptSha256: "f".repeat(64),
  },
  gate: {
    installBudgetBytes: 36_700_160,
    measuredInstallBytes: 15,
    passesInstallBudget: true,
  },
  license: {
    attribution: "BAAI FlagEmbedding",
    name: "MIT",
    notice: "tools/embedding/NOTICE.md",
    source: "https://huggingface.co/BAAI/bge-small-zh-v1.5",
  },
  model: {
    embeddingDimension: 2,
    id: "BAAI/bge-small-zh-v1.5",
    pooling: "normalized_cls",
    sourceRevision: "7999e1d3359715c523056ef9478215996d62a620",
    version: "bge-small-zh-v1.5-7999e1d-int8-v1",
  },
  schemaVersion: 1,
  tokenizer: {
    configByteSize: 2,
    configFile: "tokenizer_config.json",
    configSha256:
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    modelVersion: "bge-small-zh-v1.5-7999e1d-int8-v1",
    normalization: {
      cleanText: true,
      doLowerCase: false,
      stripAccents: false,
      tokenizeChineseChars: true,
      unicodeNormalization: "none",
    },
    queryInstruction: "为这个句子生成表示以用于检索相关文章：",
    truncation: {
      addSpecialTokens: true,
      contentTokenLimit: 510,
      direction: "right",
      maxInputTokens: 512,
      unit: "wordpiece_tokens",
    },
    version: "bge-small-zh-v1.5-7999e1d-tokenizer-v1",
    vocabularyByteSize: 3,
    vocabularyFile: "vocab.txt",
    vocabularySha256:
      "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  },
  toolchain: {},
};
