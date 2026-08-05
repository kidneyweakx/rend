import { expect, test } from "bun:test";
import { assertBundledAssetUri } from "./bundled-assets";

test("rejects remote model locations before Expo Asset can download them", () => {
  expect(() =>
    assertBundledAssetUri("https://models.example/model.int8.ort"),
  ).toThrow("cannot be materialized from a remote URL");
  expect(() =>
    assertBundledAssetUri("http://localhost:8081/model.int8.ort"),
  ).toThrow();
  expect(() =>
    assertBundledAssetUri("file:///app/model.int8.ort"),
  ).not.toThrow();
  expect(() => assertBundledAssetUri("asset:/model.int8.ort")).not.toThrow();
});
