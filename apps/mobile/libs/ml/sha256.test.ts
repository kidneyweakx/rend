import { describe, expect, test } from "bun:test";
import { Sha256, sha256Hex } from "./sha256";

const encoder = new TextEncoder();

describe("SHA-256", () => {
  test("matches the published abc digest", () => {
    expect(sha256Hex(encoder.encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("produces the same digest when input arrives in chunks", () => {
    const digest = new Sha256();
    digest.update(encoder.encode("a"));
    digest.update(encoder.encode("b"));
    digest.update(encoder.encode("c"));

    expect(digest.hex()).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
