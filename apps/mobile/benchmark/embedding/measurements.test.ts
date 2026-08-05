import { expect, test } from "bun:test";
import { POST_MAX_LENGTH } from "@repo/core";
import type {
  EmbeddingModelSession,
  TokenizedBatch,
  Tokenizer,
} from "../../libs/ml/types";
import { embedInChunks, exactPostMaxInput } from "./measurements";

test("the worst-case stress input is exactly POST_MAX_LENGTH code units", () => {
  const input = exactPostMaxInput();
  expect(input.length).toBe(POST_MAX_LENGTH);
  expect(input.trim()).toBe(input);
});

test("60-post work uses real batches and yields between chunks", async () => {
  const batchSizes: number[] = [];
  let yields = 0;
  const tokenizer: Tokenizer = {
    encodeBatch(inputs) {
      return {
        attentionMask: inputs.map(() => 1),
        batchSize: inputs.length,
        inputIds: inputs.map(() => 1),
        sequenceLength: 1,
        tokenTypeIds: inputs.map(() => 0),
      };
    },
    modelVersion: "fixture",
    version: "fixture",
  };
  const session: EmbeddingModelSession = {
    async release() {},
    async run(batch: TokenizedBatch) {
      batchSizes.push(batch.batchSize);
      return Array.from(
        { length: batch.batchSize },
        () => new Float32Array([1]),
      );
    },
  };
  const inputs = Array.from({ length: 60 }, (_, index) => ({
    role: "document" as const,
    text: `fixture-${index}`,
  }));

  const embeddings = await embedInChunks({
    inputs,
    session,
    tokenizer,
    yieldToHost: async () => {
      yields += 1;
    },
  });

  expect(embeddings).toHaveLength(60);
  expect(batchSizes).toEqual([8, 8, 8, 8, 8, 8, 8, 4]);
  expect(yields).toBe(7);
});
