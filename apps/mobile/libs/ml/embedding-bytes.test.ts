import { describe, expect, test } from "bun:test";
import { embeddingFromBytes, embeddingToBytes } from "./embedding-bytes";

describe("embedding binary storage", () => {
  test("round-trips exact float32 values without JSON precision loss", () => {
    const embedding = new Float32Array([0.125, -0.25, Math.fround(Math.PI)]);
    expect(Array.from(embeddingFromBytes(embeddingToBytes(embedding)))).toEqual(
      Array.from(embedding),
    );
  });

  test("rejects malformed blobs", () => {
    expect(() => embeddingFromBytes(new Uint8Array([1, 2, 3]))).toThrow();
  });
});
