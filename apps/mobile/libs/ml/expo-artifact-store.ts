import { Asset } from "expo-asset";
import { Directory, File, FileMode, Paths } from "expo-file-system";
import tokenizerConfig from "./artifacts/bge-small-zh-v1.5-int8/tokenizer_config.json";
import type {
  ArtifactFileStore,
  ArtifactLocation,
  ArtifactRole,
} from "./artifact-provider";
import { assertBundledAssetUri, bundledArtifactModule } from "./bundled-assets";
import { Sha256 } from "./sha256";
import type { ReadyEmbeddingArtifactManifest } from "./types";

const HASH_CHUNK_BYTES = 256 * 1024;
const YIELD_AFTER_BYTES = 1024 * 1024;

function canonicalConfigText(): string {
  return `${JSON.stringify(tokenizerConfig, null, 2)}\n`;
}

function safeDirectoryName(modelVersion: string): string {
  return modelVersion.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export class ExpoArtifactFileStore implements ArtifactFileStore {
  readonly #directory: Directory;
  readonly #fileNames: Record<ArtifactRole, string>;

  constructor(manifest: ReadyEmbeddingArtifactManifest) {
    this.#directory = new Directory(
      Paths.document,
      "ml",
      safeDirectoryName(manifest.model.version),
    );
    this.#fileNames = {
      model: manifest.artifact.file,
      tokenizerConfig: manifest.tokenizer.configFile,
      vocabulary: manifest.tokenizer.vocabularyFile,
    };
  }

  path(role: ArtifactRole, location: ArtifactLocation): string {
    const prefix = location === "temporary" ? ".pending-" : "";
    return new File(this.#directory, `${prefix}${this.#fileNames[role]}`).uri;
  }

  async info(path: string): Promise<{ byteSize: number; exists: boolean }> {
    const file = new File(path);
    return { byteSize: file.size, exists: file.exists };
  }

  async sha256(path: string): Promise<string> {
    const file = new File(path);
    if (!file.exists)
      throw new Error("Cannot hash a missing embedding artifact");
    const handle = file.open(FileMode.ReadOnly);
    const digest = new Sha256();
    let bytesSinceYield = 0;
    try {
      while ((handle.offset ?? 0) < (handle.size ?? 0)) {
        const remaining = (handle.size ?? 0) - (handle.offset ?? 0);
        const chunk = handle.readBytes(Math.min(HASH_CHUNK_BYTES, remaining));
        if (chunk.byteLength === 0)
          throw new Error("Embedding artifact ended during hashing");
        digest.update(chunk);
        bytesSinceYield += chunk.byteLength;
        if (bytesSinceYield >= YIELD_AFTER_BYTES) {
          bytesSinceYield = 0;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    } finally {
      handle.close();
    }
    return digest.hex();
  }

  async copyBundled(role: ArtifactRole, temporaryPath: string): Promise<void> {
    this.#directory.create({ idempotent: true, intermediates: true });
    const temporary = new File(temporaryPath);
    if (temporary.exists) temporary.delete();

    if (role === "tokenizerConfig") {
      temporary.create({ intermediates: true, overwrite: true });
      temporary.write(canonicalConfigText());
      return;
    }

    // `bundledArtifactModule` only returns static numeric Metro modules. In a
    // release build Expo resolves these from the app bundle; no model URL is accepted here.
    const asset = Asset.fromModule(bundledArtifactModule(role));
    assertBundledAssetUri(asset.uri);
    if (!asset.localUri) await asset.downloadAsync();
    const localUri = asset.localUri;
    if (!localUri)
      throw new Error("Bundled embedding asset has no local file URI");
    await new File(localUri).copy(temporary, { overwrite: true });
  }

  async commit(
    _role: ArtifactRole,
    temporaryPath: string,
    persistentPath: string,
  ): Promise<void> {
    this.#directory.create({ idempotent: true, intermediates: true });
    await new File(temporaryPath).move(new File(persistentPath), {
      overwrite: true,
    });
  }

  async removeTemporary(
    _role: ArtifactRole,
    temporaryPath: string,
  ): Promise<void> {
    const file = new File(temporaryPath);
    if (file.exists) file.delete();
  }
}
