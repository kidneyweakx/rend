import type {
  ArtifactFileDescriptor,
  ArtifactProvider,
  PreparedArtifactResult,
  ReadyEmbeddingArtifactManifest,
} from "./types";

export type ArtifactRole = "model" | "tokenizerConfig" | "vocabulary";
export type ArtifactLocation = "persistent" | "temporary";

export interface ArtifactFileStore {
  path(role: ArtifactRole, location: ArtifactLocation): string;
  info(path: string): Promise<{ byteSize: number; exists: boolean }>;
  sha256(path: string): Promise<string>;
  /** Copies only a statically bundled module or bundled config; never accepts a URL. */
  copyBundled(role: ArtifactRole, temporaryPath: string): Promise<void>;
  commit(
    role: ArtifactRole,
    temporaryPath: string,
    persistentPath: string,
  ): Promise<void>;
  removeTemporary(role: ArtifactRole, temporaryPath: string): Promise<void>;
}

interface ExpectedFile {
  byteSize: number;
  role: ArtifactRole;
  sha256: string;
}

function expectedFiles(
  manifest: ReadyEmbeddingArtifactManifest,
): ExpectedFile[] {
  return [
    {
      byteSize: manifest.artifact.byteSize,
      role: "model",
      sha256: manifest.artifact.sha256,
    },
    {
      byteSize: manifest.tokenizer.vocabularyByteSize,
      role: "vocabulary",
      sha256: manifest.tokenizer.vocabularySha256,
    },
    {
      byteSize: manifest.tokenizer.configByteSize,
      role: "tokenizerConfig",
      sha256: manifest.tokenizer.configSha256,
    },
  ];
}

/** Two-phase restore: verify every temporary file before replacing any persistent file. */
export class VerifiedArtifactProvider implements ArtifactProvider {
  readonly #store: ArtifactFileStore;

  constructor(store: ArtifactFileStore) {
    this.#store = store;
  }

  async prepare(
    manifest: ReadyEmbeddingArtifactManifest,
  ): Promise<PreparedArtifactResult> {
    const readyFiles = new Map<ArtifactRole, ArtifactFileDescriptor>();
    const staged: Array<{
      expected: ExpectedFile;
      persistentPath: string;
      temporaryPath: string;
    }> = [];

    for (const expected of expectedFiles(manifest)) {
      const persistentPath = this.#store.path(expected.role, "persistent");
      const persistentInfo = await this.#store.info(persistentPath);
      if (
        persistentInfo.exists &&
        persistentInfo.byteSize === expected.byteSize &&
        (await this.#store.sha256(persistentPath)) === expected.sha256
      ) {
        readyFiles.set(expected.role, {
          byteSize: persistentInfo.byteSize,
          path: persistentPath,
        });
        continue;
      }

      const temporaryPath = this.#store.path(expected.role, "temporary");
      try {
        await this.#store.copyBundled(expected.role, temporaryPath);
      } catch {
        await this.#removeStaged(staged);
        await this.#store
          .removeTemporary(expected.role, temporaryPath)
          .catch(() => undefined);
        return { detail: "bundle_unreadable", kind: "artifact_missing" };
      }

      const temporaryInfo = await this.#store.info(temporaryPath);
      const actualSha256 = temporaryInfo.exists
        ? await this.#store.sha256(temporaryPath)
        : "";
      if (
        !temporaryInfo.exists ||
        temporaryInfo.byteSize !== expected.byteSize ||
        actualSha256 !== expected.sha256
      ) {
        await this.#removeStaged(staged);
        await this.#store
          .removeTemporary(expected.role, temporaryPath)
          .catch(() => undefined);
        return {
          actualSha256,
          expectedSha256: expected.sha256,
          file:
            expected.role === "tokenizerConfig"
              ? "tokenizer_config"
              : expected.role,
          kind: "checksum_mismatch",
        };
      }
      staged.push({ expected, persistentPath, temporaryPath });
    }

    try {
      for (const item of staged) {
        await this.#store.commit(
          item.expected.role,
          item.temporaryPath,
          item.persistentPath,
        );
        readyFiles.set(item.expected.role, {
          byteSize: item.expected.byteSize,
          path: item.persistentPath,
        });
      }
    } catch {
      await this.#removeStaged(staged);
      return { detail: "bundle_unreadable", kind: "artifact_missing" };
    }

    const model = readyFiles.get("model");
    const tokenizerConfig = readyFiles.get("tokenizerConfig");
    const vocabulary = readyFiles.get("vocabulary");
    if (!model || !tokenizerConfig || !vocabulary) {
      return { detail: "bundle_unreadable", kind: "artifact_missing" };
    }
    return { files: { model, tokenizerConfig, vocabulary }, kind: "ready" };
  }

  async #removeStaged(
    staged: readonly { expected: ExpectedFile; temporaryPath: string }[],
  ): Promise<void> {
    await Promise.all(
      staged.map((item) =>
        this.#store
          .removeTemporary(item.expected.role, item.temporaryPath)
          .catch(() => undefined),
      ),
    );
  }
}
