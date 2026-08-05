import { describe, expect, test } from "bun:test";
import {
  VerifiedArtifactProvider,
  type ArtifactFileStore,
  type ArtifactRole,
} from "./artifact-provider";
import { readyManifest } from "./test-helpers";

function createStore(options?: {
  bundled?: Partial<Record<ArtifactRole, { bytes: number; sha256: string }>>;
  persistent?: Partial<Record<ArtifactRole, { bytes: number; sha256: string }>>;
}) {
  const persistent = new Map<ArtifactRole, { bytes: number; sha256: string }>(
    Object.entries(options?.persistent ?? {}) as Array<
      [ArtifactRole, { bytes: number; sha256: string }]
    >,
  );
  const temporary = new Map<ArtifactRole, { bytes: number; sha256: string }>();
  const copies: ArtifactRole[] = [];
  const commits: ArtifactRole[] = [];
  const store: ArtifactFileStore = {
    path(role, location) {
      return `${location}:${role}`;
    },
    async info(path) {
      const [location, role] = path.split(":") as [
        "persistent" | "temporary",
        ArtifactRole,
      ];
      const value =
        location === "persistent" ? persistent.get(role) : temporary.get(role);
      return value
        ? { byteSize: value.bytes, exists: true }
        : { byteSize: 0, exists: false };
    },
    async sha256(path) {
      const [location, role] = path.split(":") as [
        "persistent" | "temporary",
        ArtifactRole,
      ];
      const value =
        location === "persistent" ? persistent.get(role) : temporary.get(role);
      if (!value) throw new Error("missing file");
      return value.sha256;
    },
    async copyBundled(role) {
      copies.push(role);
      const value = options?.bundled?.[role];
      if (!value) throw new Error("bundle unavailable");
      temporary.set(role, value);
    },
    async commit(role) {
      commits.push(role);
      const value = temporary.get(role);
      if (!value) throw new Error("missing temporary file");
      persistent.set(role, value);
      temporary.delete(role);
    },
    async removeTemporary(role) {
      temporary.delete(role);
    },
  };
  return { commits, copies, persistent, store };
}

const expected = {
  model: { bytes: 10, sha256: readyManifest.artifact.sha256 },
  tokenizerConfig: { bytes: 2, sha256: readyManifest.tokenizer.configSha256 },
  vocabulary: { bytes: 3, sha256: readyManifest.tokenizer.vocabularySha256 },
};

describe("VerifiedArtifactProvider", () => {
  test("uses already-verified persistent files without touching the bundle", async () => {
    const harness = createStore({ persistent: expected });
    const provider = new VerifiedArtifactProvider(harness.store);

    expect(await provider.prepare(readyManifest)).toEqual({
      kind: "ready",
      files: {
        model: { byteSize: 10, path: "persistent:model" },
        tokenizerConfig: { byteSize: 2, path: "persistent:tokenizerConfig" },
        vocabulary: { byteSize: 3, path: "persistent:vocabulary" },
      },
    });
    expect(harness.copies).toEqual([]);
    expect(harness.commits).toEqual([]);
  });

  test("recovers a missing or corrupt persistent copy from every verified bundled file", async () => {
    const harness = createStore({
      bundled: expected,
      persistent: {
        model: { bytes: 10, sha256: "d".repeat(64) },
      },
    });
    const provider = new VerifiedArtifactProvider(harness.store);

    expect((await provider.prepare(readyManifest)).kind).toBe("ready");
    expect(harness.copies).toEqual(["model", "vocabulary", "tokenizerConfig"]);
    expect(harness.commits).toEqual(["model", "vocabulary", "tokenizerConfig"]);
  });

  test("does not commit any file when one bundled checksum is wrong", async () => {
    const harness = createStore({
      bundled: {
        ...expected,
        vocabulary: { bytes: 3, sha256: "d".repeat(64) },
      },
    });
    const provider = new VerifiedArtifactProvider(harness.store);

    expect(await provider.prepare(readyManifest)).toEqual({
      actualSha256: "d".repeat(64),
      expectedSha256: readyManifest.tokenizer.vocabularySha256,
      file: "vocabulary",
      kind: "checksum_mismatch",
    });
    expect(harness.commits).toEqual([]);
  });

  test("surfaces an unreadable bundled source instead of downloading a replacement", async () => {
    const harness = createStore({ bundled: { model: expected.model } });
    const provider = new VerifiedArtifactProvider(harness.store);

    expect(await provider.prepare(readyManifest)).toEqual({
      detail: "bundle_unreadable",
      kind: "artifact_missing",
    });
    expect(harness.commits).toEqual([]);
  });
});
