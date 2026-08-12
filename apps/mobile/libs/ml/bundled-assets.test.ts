import { expect, test } from "bun:test";
import {
  assertBundledAssetUri,
  resolveBundledAssetUri,
} from "./bundled-assets";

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

test("uses an available local asset URI even when Expo metadata is remote", async () => {
  let downloads = 0;
  const uri = await resolveBundledAssetUri({
    uri: "https://assets.example/model.int8.ort",
    localUri: "file:///app/assets/model.int8.ort",
    async downloadAsync() {
      downloads += 1;
    },
  });

  expect(uri).toBe("file:///app/assets/model.int8.ort");
  expect(downloads).toBe(0);
});

test("materializes a non-file bundled URI before returning it", async () => {
  const asset = {
    uri: "asset:/model.int8.ort",
    localUri: null as string | null,
    async downloadAsync() {
      asset.localUri = "file:///cache/model.int8.ort";
    },
  };

  await expect(resolveBundledAssetUri(asset)).resolves.toBe(
    "file:///cache/model.int8.ort",
  );
});
