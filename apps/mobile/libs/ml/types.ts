export type EmbeddingRole = "document" | "query";

export interface EmbeddingInput {
  role: EmbeddingRole;
  text: string;
}

export interface PostEmbeddingInput {
  postId: string;
  text: string;
}

export interface RuleEmbeddingInput {
  ruleId: string;
  text: string;
}

export interface TokenizedBatch {
  attentionMask: number[];
  batchSize: number;
  inputIds: number[];
  sequenceLength: number;
  tokenTypeIds: number[];
}

export interface Tokenizer {
  readonly modelVersion: string;
  readonly version: string;
  encodeBatch(inputs: readonly EmbeddingInput[]): TokenizedBatch;
}

export interface TokenizerProvider {
  readonly modelVersion: string;
  readonly version: string;
  load(
    files: Extract<PreparedArtifactResult, { kind: "ready" }>["files"],
  ): Promise<Tokenizer>;
}

export interface ArtifactFileDescriptor {
  byteSize: number;
  path: string;
}

export type PreparedArtifactResult =
  | {
      kind: "ready";
      files: {
        model: ArtifactFileDescriptor;
        tokenizerConfig: ArtifactFileDescriptor;
        vocabulary: ArtifactFileDescriptor;
      };
    }
  | {
      kind: "artifact_missing";
      detail: "bundle_unreadable" | "manifest_unbuilt";
    }
  | {
      kind: "checksum_mismatch";
      actualSha256: string;
      expectedSha256: string;
      file: "model" | "tokenizer_config" | "vocabulary";
    };

export interface ArtifactProvider {
  prepare(
    manifest: ReadyEmbeddingArtifactManifest,
  ): Promise<PreparedArtifactResult>;
}

export interface EmbeddingModelSession {
  run(batch: TokenizedBatch): Promise<readonly Float32Array[]>;
  release(): Promise<void>;
}

export interface EmbeddingModelRuntime {
  createSession(modelPath: string): Promise<EmbeddingModelSession>;
}

export interface EmbeddingCache {
  get(postId: string, modelVersion: string): Promise<Float32Array | null>;
  /** Returns the already-stored value if another writer won the unique-key race. */
  put(
    postId: string,
    modelVersion: string,
    embedding: Float32Array,
  ): Promise<Float32Array>;
  clearModelVersion(modelVersion: string): Promise<void>;
}

/** Persistent cache for user-owned topping/avoid query vectors. */
export interface RuleEmbeddingCache {
  getRule(
    ruleId: string,
    text: string,
    modelVersion: string,
  ): Promise<Float32Array | null>;
  putRule(
    ruleId: string,
    text: string,
    modelVersion: string,
    embedding: Float32Array,
  ): Promise<Float32Array>;
}

export interface ManifestModel {
  embeddingDimension: number;
  id: string;
  pooling: "normalized_cls";
  sourceRevision: string;
  version: string;
}

export interface ManifestTokenizerNormalization {
  cleanText: boolean;
  doLowerCase: boolean;
  stripAccents: boolean;
  tokenizeChineseChars: boolean;
  unicodeNormalization: "none";
}

export interface ManifestTokenizerTruncation {
  addSpecialTokens: true;
  contentTokenLimit: number;
  direction: "right";
  maxInputTokens: number;
  unit: "wordpiece_tokens";
}

export interface ManifestExport {
  quantization: {
    activationType: "QUInt8";
    format: "QOperator";
    operators: readonly ("Gather" | "MatMul")[];
    perChannel: boolean;
    weightType: "QInt8";
  };
  reducedRuntime: {
    byteSize: number;
    configFile: string;
    enableTypeReduction: true;
    optimizationStyle: "Fixed";
    sha256: string;
    targetPlatform: "arm";
  };
  record: string;
  requirements: string;
  requirementsSha256: string;
  script: string;
  scriptSha256: string;
}

export interface UnbuiltManifestExport extends Omit<
  ManifestExport,
  "reducedRuntime"
> {
  reducedRuntime: Omit<
    ManifestExport["reducedRuntime"],
    "byteSize" | "sha256"
  > & {
    byteSize: null;
    sha256: null;
  };
}

export interface ManifestLicense {
  attribution: string;
  name: "MIT";
  notice: string;
  source: string;
}

export interface ReadyEmbeddingArtifactManifest {
  artifact: {
    byteSize: number;
    file: string;
    format: "onnx" | "ort";
    sha256: string;
  };
  buildStatus: "ready";
  export: ManifestExport;
  gate: {
    installBudgetBytes: number;
    measuredInstallBytes: number;
    passesInstallBudget: boolean;
  };
  license: ManifestLicense;
  model: ManifestModel;
  schemaVersion: 1;
  tokenizer: {
    configByteSize: number;
    configFile: string;
    configSha256: string;
    modelVersion: string;
    normalization: ManifestTokenizerNormalization;
    queryInstruction: string;
    truncation: ManifestTokenizerTruncation;
    version: string;
    vocabularyByteSize: number;
    vocabularyFile: string;
    vocabularySha256: string;
  };
  toolchain: Readonly<Record<string, string>>;
}

export interface UnbuiltEmbeddingArtifactManifest {
  artifact: {
    byteSize: null;
    file: string;
    format: "onnx" | "ort";
    sha256: null;
  };
  buildStatus: "unbuilt";
  export: UnbuiltManifestExport;
  gate: {
    installBudgetBytes: number;
    measuredInstallBytes: null;
    passesInstallBudget: null;
  };
  license: ManifestLicense;
  model: ManifestModel;
  schemaVersion: 1;
  tokenizer: {
    configByteSize: null;
    configFile: string;
    configSha256: null;
    modelVersion: string;
    normalization: ManifestTokenizerNormalization;
    queryInstruction: string;
    truncation: ManifestTokenizerTruncation;
    version: string;
    vocabularyByteSize: null;
    vocabularyFile: string;
    vocabularySha256: null;
  };
  toolchain: Readonly<Record<string, string>>;
}

export type EmbeddingArtifactManifest =
  ReadyEmbeddingArtifactManifest | UnbuiltEmbeddingArtifactManifest;

export type EmbeddingModelState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; modelVersion: string }
  | {
      kind: "artifact_missing";
      detail: "bundle_unreadable" | "manifest_unbuilt";
    }
  | {
      kind: "checksum_mismatch";
      actualSha256: string;
      expectedSha256: string;
      file: "model" | "tokenizer_config" | "vocabulary";
    }
  | {
      actualModelVersion: string;
      actualTokenizerVersion: string;
      expectedModelVersion: string;
      expectedTokenizerVersion: string;
      kind: "version_mismatch";
    }
  | { kind: "inference_failed"; reason: "oom" | "throw" };

export type RulesFallbackReason =
  | "artifact_missing"
  | "cache_error"
  | "checksum_mismatch"
  | "not_ready"
  | "oom"
  | "throw"
  | "version_mismatch";

export type EmbeddingOutcome =
  | { embedding: Float32Array; kind: "embedding"; modelVersion: string }
  | { kind: "rules_fallback"; reason: RulesFallbackReason };
