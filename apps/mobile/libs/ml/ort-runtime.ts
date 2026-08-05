import type {
  InferenceSession,
  Tensor as OrtTensor,
} from "onnxruntime-react-native";
import type {
  EmbeddingModelRuntime,
  EmbeddingModelSession,
  TokenizedBatch,
} from "./types";

class OrtEmbeddingSession implements EmbeddingModelSession {
  readonly #session: InferenceSession;
  readonly #Tensor: typeof OrtTensor;

  constructor(session: InferenceSession, Tensor: typeof OrtTensor) {
    this.#session = session;
    this.#Tensor = Tensor;
  }

  async run(batch: TokenizedBatch): Promise<readonly Float32Array[]> {
    if (batch.batchSize === 0 || batch.sequenceLength === 0) return [];
    const dimensions = [batch.batchSize, batch.sequenceLength] as const;
    const feeds = {
      attention_mask: new this.#Tensor(
        "int64",
        BigInt64Array.from(batch.attentionMask, BigInt),
        dimensions,
      ),
      input_ids: new this.#Tensor(
        "int64",
        BigInt64Array.from(batch.inputIds, BigInt),
        dimensions,
      ),
      token_type_ids: new this.#Tensor(
        "int64",
        BigInt64Array.from(batch.tokenTypeIds, BigInt),
        dimensions,
      ),
    };
    const results = await this.#session.run(feeds, ["embedding"]);
    const output = results.embedding;
    if (!output || output.type !== "float32" || output.dims.length !== 2) {
      throw new Error("ORT embedding output has an unexpected type or shape");
    }
    const [outputBatch, dimension] = output.dims;
    if (outputBatch !== batch.batchSize || !dimension || dimension < 1) {
      throw new Error("ORT embedding output batch dimension is invalid");
    }

    const data = output.data as Float32Array;
    const embeddings: Float32Array[] = [];
    for (let index = 0; index < outputBatch; index += 1) {
      embeddings.push(data.slice(index * dimension, (index + 1) * dimension));
    }
    return embeddings;
  }

  release(): Promise<void> {
    return this.#session.release();
  }
}

export class OrtEmbeddingRuntime implements EmbeddingModelRuntime {
  async createSession(modelPath: string): Promise<EmbeddingModelSession> {
    // Keep native ORT module evaluation behind explicit post-paint initialization.
    const { InferenceSession, Tensor } =
      await import("onnxruntime-react-native");
    const session = await InferenceSession.create(modelPath, {
      enableCpuMemArena: true,
      enableMemPattern: true,
      executionMode: "sequential",
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      interOpNumThreads: 1,
      intraOpNumThreads: 2,
      logSeverityLevel: 3,
    });
    return new OrtEmbeddingSession(session, Tensor);
  }
}
