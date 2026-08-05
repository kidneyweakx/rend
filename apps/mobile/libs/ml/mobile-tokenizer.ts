import { File } from "expo-file-system";
import tokenizerConfig from "./artifacts/bge-small-zh-v1.5-int8/tokenizer_config.json";
import { BertWordPieceTokenizer, type BertTokenizerConfig } from "./tokenizer";
import type {
  ReadyEmbeddingArtifactManifest,
  Tokenizer,
  TokenizerProvider,
} from "./types";

export class MobileTokenizerProvider implements TokenizerProvider {
  readonly modelVersion: string;
  readonly version: string;
  readonly #manifest: ReadyEmbeddingArtifactManifest;

  constructor(manifest: ReadyEmbeddingArtifactManifest) {
    this.#manifest = manifest;
    this.modelVersion = manifest.tokenizer.modelVersion;
    this.version = manifest.tokenizer.version;
  }

  async load(
    files: Parameters<TokenizerProvider["load"]>[0],
  ): Promise<Tokenizer> {
    const vocabulary = await new File(files.vocabulary.path).text();
    return new BertWordPieceTokenizer(
      vocabulary,
      tokenizerConfig as BertTokenizerConfig,
      {
        modelVersion: this.#manifest.model.version,
        queryInstruction: this.#manifest.tokenizer.queryInstruction,
        version: this.#manifest.tokenizer.version,
      },
    );
  }
}
