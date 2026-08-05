import type { EmbeddingInput, TokenizedBatch, Tokenizer } from "./types";

export interface BertTokenizerConfig {
  cleanText: boolean;
  clsToken: string;
  doBasicTokenize: true;
  doLowerCase: boolean;
  maskToken: string;
  maxInputCharsPerWord: number;
  modelMaxLength: number;
  neverSplit: readonly string[];
  padToken: string;
  sepToken: string;
  stripAccents: boolean;
  tokenizeChineseChars: boolean;
  unkToken: string;
}

export interface BertTokenizerIdentity {
  modelVersion: string;
  queryInstruction: string;
  version: string;
}

export interface EncodedText {
  attentionMask: number[];
  inputIds: number[];
  tokenTypeIds: number[];
}

const CONTROL = /^\p{C}$/u;
const PUNCTUATION = /^\p{P}$/u;
const SPACE_SEPARATOR = /^\p{Zs}$/u;
const NON_SPACING_MARK = /^\p{Mn}$/u;

function isWhitespace(character: string): boolean {
  return (
    character === " " ||
    character === "\t" ||
    character === "\n" ||
    character === "\r" ||
    SPACE_SEPARATOR.test(character)
  );
}

function isControl(character: string): boolean {
  if (character === "\t" || character === "\n" || character === "\r")
    return false;
  return CONTROL.test(character);
}

function isPunctuation(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  if (
    (codePoint >= 33 && codePoint <= 47) ||
    (codePoint >= 58 && codePoint <= 64) ||
    (codePoint >= 91 && codePoint <= 96) ||
    (codePoint >= 123 && codePoint <= 126)
  ) {
    return true;
  }
  return PUNCTUATION.test(character);
}

function isChineseCharacter(codePoint: number): boolean {
  return (
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x20000 && codePoint <= 0x2a6df) ||
    (codePoint >= 0x2a700 && codePoint <= 0x2b73f) ||
    (codePoint >= 0x2b740 && codePoint <= 0x2b81f) ||
    (codePoint >= 0x2b820 && codePoint <= 0x2ceaf) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0x2f800 && codePoint <= 0x2fa1f)
  );
}

function whitespaceTokenize(text: string): string[] {
  const trimmed = text.trim();
  return trimmed.length === 0 ? [] : trimmed.split(/\s+/u);
}

function stripAccents(text: string): string {
  return Array.from(text.normalize("NFD"))
    .filter((character) => !NON_SPACING_MARK.test(character))
    .join("");
}

function splitOnPunctuation(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  for (const character of text) {
    if (isPunctuation(character)) {
      if (current.length > 0) tokens.push(current);
      tokens.push(character);
      current = "";
    } else {
      current += character;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/** A dependency-free port of Hugging Face's BertTokenizer BasicTokenizer + WordPiece path. */
export class BertWordPieceTokenizer implements Tokenizer {
  readonly modelVersion: string;
  readonly version: string;
  readonly #config: BertTokenizerConfig;
  readonly #queryInstruction: string;
  readonly #tokenIds: ReadonlyMap<string, number>;
  readonly #neverSplit: ReadonlySet<string>;

  constructor(
    vocabularyText: string,
    config: BertTokenizerConfig,
    identity: BertTokenizerIdentity = {
      modelVersion: "",
      queryInstruction: "",
      version: "",
    },
  ) {
    const vocabulary = vocabularyText.replace(/\r\n/g, "\n").split("\n");
    if (vocabulary.at(-1) === "") vocabulary.pop();
    this.#tokenIds = new Map(vocabulary.map((token, index) => [token, index]));
    this.#config = config;
    this.#queryInstruction = identity.queryInstruction;
    this.modelVersion = identity.modelVersion;
    this.version = identity.version;
    this.#neverSplit = new Set([
      ...config.neverSplit,
      config.clsToken,
      config.maskToken,
      config.padToken,
      config.sepToken,
      config.unkToken,
    ]);

    for (const specialToken of [
      config.padToken,
      config.unkToken,
      config.clsToken,
      config.sepToken,
      config.maskToken,
    ]) {
      if (!this.#tokenIds.has(specialToken)) {
        throw new Error(
          `Tokenizer vocabulary is missing required token ${specialToken}`,
        );
      }
    }
    if (config.modelMaxLength < 2) {
      throw new Error(
        "Tokenizer modelMaxLength must leave room for CLS and SEP",
      );
    }
  }

  encode(text: string, role: "document" | "query" = "document"): EncodedText {
    const prepared =
      role === "query" ? `${this.#queryInstruction}${text}` : text;
    const contentTokens = this.#wordPieceTokenize(
      this.#basicTokenize(prepared),
    ).slice(0, this.#config.modelMaxLength - 2);
    const tokens = [
      this.#config.clsToken,
      ...contentTokens,
      this.#config.sepToken,
    ];
    const unknownId = this.#requiredTokenId(this.#config.unkToken);
    const inputIds = tokens.map(
      (token) => this.#tokenIds.get(token) ?? unknownId,
    );
    return {
      attentionMask: inputIds.map(() => 1),
      inputIds,
      tokenTypeIds: inputIds.map(() => 0),
    };
  }

  encodeBatch(inputs: readonly (EmbeddingInput | string)[]): TokenizedBatch {
    const encoded = inputs.map((input) =>
      typeof input === "string"
        ? this.encode(input)
        : this.encode(input.text, input.role),
    );
    const sequenceLength = Math.max(
      0,
      ...encoded.map((item) => item.inputIds.length),
    );
    const padId = this.#requiredTokenId(this.#config.padToken);
    const inputIds: number[] = [];
    const attentionMask: number[] = [];
    const tokenTypeIds: number[] = [];

    for (const item of encoded) {
      const padding = sequenceLength - item.inputIds.length;
      inputIds.push(...item.inputIds, ...Array<number>(padding).fill(padId));
      attentionMask.push(
        ...item.attentionMask,
        ...Array<number>(padding).fill(0),
      );
      tokenTypeIds.push(
        ...item.tokenTypeIds,
        ...Array<number>(padding).fill(0),
      );
    }

    return {
      attentionMask,
      batchSize: encoded.length,
      inputIds,
      sequenceLength,
      tokenTypeIds,
    };
  }

  #basicTokenize(text: string): string[] {
    let cleaned = "";
    for (const character of text) {
      const codePoint = character.codePointAt(0) ?? 0;
      if (
        codePoint === 0 ||
        codePoint === 0xfffd ||
        (this.#config.cleanText && isControl(character))
      ) {
        continue;
      }
      const normalizedCharacter =
        this.#config.cleanText && isWhitespace(character) ? " " : character;
      if (this.#config.tokenizeChineseChars && isChineseCharacter(codePoint)) {
        cleaned += ` ${normalizedCharacter} `;
      } else {
        cleaned += normalizedCharacter;
      }
    }

    const output: string[] = [];
    for (const originalToken of whitespaceTokenize(cleaned)) {
      if (this.#neverSplit.has(originalToken)) {
        output.push(originalToken);
        continue;
      }

      let token = originalToken;
      if (this.#config.doLowerCase) token = token.toLowerCase();
      if (this.#config.stripAccents) token = stripAccents(token);
      output.push(...splitOnPunctuation(token));
    }
    return whitespaceTokenize(output.join(" "));
  }

  #wordPieceTokenize(basicTokens: readonly string[]): string[] {
    const output: string[] = [];
    for (const token of basicTokens) {
      if (this.#neverSplit.has(token)) {
        output.push(token);
        continue;
      }
      const characters = Array.from(token);
      if (characters.length > this.#config.maxInputCharsPerWord) {
        output.push(this.#config.unkToken);
        continue;
      }

      const pieces: string[] = [];
      let start = 0;
      let bad = false;
      while (start < characters.length) {
        let end = characters.length;
        let match: string | null = null;
        while (start < end) {
          const slice = characters.slice(start, end).join("");
          const candidate = start === 0 ? slice : `##${slice}`;
          if (this.#tokenIds.has(candidate)) {
            match = candidate;
            break;
          }
          end -= 1;
        }
        if (match === null) {
          bad = true;
          break;
        }
        pieces.push(match);
        start = end;
      }
      output.push(...(bad ? [this.#config.unkToken] : pieces));
    }
    return output;
  }

  #requiredTokenId(token: string): number {
    const tokenId = this.#tokenIds.get(token);
    if (tokenId === undefined)
      throw new Error(
        `Tokenizer vocabulary is missing required token ${token}`,
      );
    return tokenId;
  }
}
