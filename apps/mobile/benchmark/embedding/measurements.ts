import { POST_MAX_LENGTH } from "@repo/core";
import type {
  EmbeddingInput,
  EmbeddingModelSession,
  Tokenizer,
} from "../../libs/ml/types";

export const BENCHMARK_CHUNK_SIZE = 8;

const WORST_CASE_SOURCE =
  "這是一段用來測量裝置端語意模型最壞輸入長度的繁體中文貼文，內容刻意保持一般標點與完整句子，並重複描述閱讀、散步、料理、音樂、社區和日常生活。";

export function exactPostMaxInput(): string {
  const repeated = WORST_CASE_SOURCE.repeat(
    Math.ceil(POST_MAX_LENGTH / WORST_CASE_SOURCE.length) + 1,
  );
  return repeated.slice(0, POST_MAX_LENGTH);
}

export async function embedInChunks(input: {
  chunkSize?: number;
  inputs: readonly EmbeddingInput[];
  session: EmbeddingModelSession;
  tokenizer: Tokenizer;
  yieldToHost?: () => Promise<void>;
}): Promise<Float32Array[]> {
  const chunkSize = input.chunkSize ?? BENCHMARK_CHUNK_SIZE;
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
    throw new Error("Benchmark chunk size must be a positive integer");
  }
  const yieldToHost =
    input.yieldToHost ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const embeddings: Float32Array[] = [];
  for (let offset = 0; offset < input.inputs.length; offset += chunkSize) {
    if (offset > 0) await yieldToHost();
    const chunk = input.inputs.slice(offset, offset + chunkSize);
    const output = await input.session.run(input.tokenizer.encodeBatch(chunk));
    if (output.length !== chunk.length) {
      throw new Error(
        `Benchmark inference returned ${output.length} rows for ${chunk.length} inputs`,
      );
    }
    embeddings.push(...output);
  }
  return embeddings;
}
