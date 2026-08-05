import manifestJson from "./artifacts/bge-small-zh-v1.5-int8/manifest.json";
import type { EmbeddingArtifactManifest } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recordAt(
  parent: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = parent[key];
  if (!isRecord(value))
    throw new Error(`Embedding manifest ${key} must be an object`);
  return value;
}

function requireString(parent: Record<string, unknown>, key: string): string {
  const value = parent[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Embedding manifest ${key} must be a non-empty string`);
  }
  return value;
}

function requirePositiveInteger(
  parent: Record<string, unknown>,
  key: string,
): number {
  const value = parent[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Embedding manifest ${key} must be a positive integer`);
  }
  return value;
}

function requireSha256(parent: Record<string, unknown>, key: string): string {
  const value = requireString(parent, key);
  if (!/^[a-f0-9]{64}$/.test(value)) {
    throw new Error(`Embedding manifest ${key} must be a lowercase SHA-256`);
  }
  return value;
}

function requireRelativeFile(
  parent: Record<string, unknown>,
  key: string,
): string {
  const value = requireString(parent, key);
  if (value.startsWith("/") || value.includes("..") || value.includes("\\")) {
    throw new Error(
      `Embedding manifest ${key} must be a safe relative file name`,
    );
  }
  return value;
}

/** Runtime validation keeps a hand-edited manifest from becoming a plausible model mismatch. */
export function parseEmbeddingArtifactManifest(
  value: unknown,
): EmbeddingArtifactManifest {
  if (!isRecord(value)) throw new Error("Embedding manifest must be an object");
  if (value.schemaVersion !== 1)
    throw new Error("Unsupported embedding manifest schema");
  if (value.buildStatus !== "ready" && value.buildStatus !== "unbuilt") {
    throw new Error("Embedding manifest buildStatus must be ready or unbuilt");
  }

  const model = recordAt(value, "model");
  const modelVersion = requireString(model, "version");
  requireString(model, "id");
  requireString(model, "sourceRevision");
  requirePositiveInteger(model, "embeddingDimension");
  if (model.pooling !== "normalized_cls")
    throw new Error("Unsupported embedding pooling contract");

  const artifact = recordAt(value, "artifact");
  if (artifact.format !== "onnx" && artifact.format !== "ort") {
    throw new Error("Embedding artifact format must be onnx or ort");
  }
  requireRelativeFile(artifact, "file");

  const tokenizer = recordAt(value, "tokenizer");
  requireString(tokenizer, "version");
  if (requireString(tokenizer, "modelVersion") !== modelVersion) {
    throw new Error(
      "Embedding tokenizer modelVersion must match model version",
    );
  }
  requireRelativeFile(tokenizer, "vocabularyFile");
  requireRelativeFile(tokenizer, "configFile");
  requireString(tokenizer, "queryInstruction");

  const normalization = recordAt(tokenizer, "normalization");
  for (const key of [
    "cleanText",
    "doLowerCase",
    "stripAccents",
    "tokenizeChineseChars",
  ]) {
    if (typeof normalization[key] !== "boolean") {
      throw new Error(
        `Embedding tokenizer normalization.${key} must be boolean`,
      );
    }
  }
  if (normalization.unicodeNormalization !== "none") {
    throw new Error(
      "Embedding tokenizer must not apply normalization absent from the source tokenizer",
    );
  }

  const truncation = recordAt(tokenizer, "truncation");
  const maxInputTokens = requirePositiveInteger(truncation, "maxInputTokens");
  if (
    truncation.unit !== "wordpiece_tokens" ||
    truncation.direction !== "right" ||
    truncation.addSpecialTokens !== true ||
    truncation.contentTokenLimit !== maxInputTokens - 2
  ) {
    throw new Error("Embedding tokenizer truncation contract is inconsistent");
  }

  const exportContract = recordAt(value, "export");
  requireString(exportContract, "script");
  requireSha256(exportContract, "scriptSha256");
  requireString(exportContract, "requirements");
  requireSha256(exportContract, "requirementsSha256");
  requireRelativeFile(exportContract, "record");
  const quantization = recordAt(exportContract, "quantization");
  if (
    quantization.format !== "QOperator" ||
    quantization.weightType !== "QInt8" ||
    quantization.activationType !== "QUInt8" ||
    quantization.perChannel !== true ||
    !Array.isArray(quantization.operators) ||
    !quantization.operators.includes("Gather") ||
    !quantization.operators.includes("MatMul")
  ) {
    throw new Error("Embedding INT8 quantization contract is incomplete");
  }
  const reducedRuntime = recordAt(exportContract, "reducedRuntime");
  requireRelativeFile(reducedRuntime, "configFile");
  if (
    reducedRuntime.enableTypeReduction !== true ||
    reducedRuntime.optimizationStyle !== "Fixed" ||
    reducedRuntime.targetPlatform !== "arm"
  ) {
    throw new Error("Embedding reduced runtime contract is incomplete");
  }

  const license = recordAt(value, "license");
  if (license.name !== "MIT")
    throw new Error("Unexpected embedding model license");
  requireString(license, "source");
  requireString(license, "attribution");
  requireString(license, "notice");

  const gate = recordAt(value, "gate");
  requirePositiveInteger(gate, "installBudgetBytes");
  const toolchain = recordAt(value, "toolchain");
  for (const [name, version] of Object.entries(toolchain)) {
    if (
      name.length === 0 ||
      typeof version !== "string" ||
      version.length === 0
    ) {
      throw new Error(
        "Embedding manifest toolchain entries must be non-empty strings",
      );
    }
  }

  if (value.buildStatus === "ready") {
    requireSha256(artifact, "sha256");
    requirePositiveInteger(artifact, "byteSize");
    requireSha256(tokenizer, "vocabularySha256");
    requirePositiveInteger(tokenizer, "vocabularyByteSize");
    requireSha256(tokenizer, "configSha256");
    requirePositiveInteger(tokenizer, "configByteSize");
    requireSha256(reducedRuntime, "sha256");
    requirePositiveInteger(reducedRuntime, "byteSize");
    const measuredInstallBytes = requirePositiveInteger(
      gate,
      "measuredInstallBytes",
    );
    if (
      gate.passesInstallBudget !==
      measuredInstallBytes <= (gate.installBudgetBytes as number)
    ) {
      throw new Error(
        "Embedding install gate result does not match measured bytes",
      );
    }
  } else if (
    artifact.sha256 !== null ||
    artifact.byteSize !== null ||
    tokenizer.vocabularySha256 !== null ||
    tokenizer.vocabularyByteSize !== null ||
    tokenizer.configSha256 !== null ||
    tokenizer.configByteSize !== null ||
    reducedRuntime.sha256 !== null ||
    reducedRuntime.byteSize !== null ||
    gate.measuredInstallBytes !== null ||
    gate.passesInstallBudget !== null ||
    Object.keys(toolchain).length > 0
  ) {
    throw new Error(
      "Unbuilt embedding manifest must not contain fabricated measurements",
    );
  }

  return value as unknown as EmbeddingArtifactManifest;
}

export const embeddingArtifactManifest =
  parseEmbeddingArtifactManifest(manifestJson);
