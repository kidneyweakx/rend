import { describe, expect, test } from "bun:test";
import { BertWordPieceTokenizer, type BertTokenizerConfig } from "./tokenizer";

const vocabulary = [
  "[PAD]",
  "[unused1]",
  "[UNK]",
  "[CLS]",
  "[SEP]",
  "[MASK]",
  "台",
  "灣",
  "咖",
  "啡",
  "#",
  "tech",
  "##news",
  "hello",
  ",",
  "世",
  "界",
  "!",
].join("\n");

const config: BertTokenizerConfig = {
  cleanText: true,
  clsToken: "[CLS]",
  doBasicTokenize: true,
  doLowerCase: false,
  maskToken: "[MASK]",
  maxInputCharsPerWord: 100,
  modelMaxLength: 8,
  neverSplit: [],
  padToken: "[PAD]",
  sepToken: "[SEP]",
  stripAccents: false,
  tokenizeChineseChars: true,
  unkToken: "[UNK]",
};

describe("BertWordPieceTokenizer", () => {
  test("splits Chinese characters and adds the BERT special tokens", () => {
    const tokenizer = new BertWordPieceTokenizer(vocabulary, config);

    expect(tokenizer.encode("台灣咖啡")).toEqual({
      attentionMask: [1, 1, 1, 1, 1, 1],
      inputIds: [3, 6, 7, 8, 9, 4],
      tokenTypeIds: [0, 0, 0, 0, 0, 0],
    });
  });

  test("matches BasicTokenizer punctuation and configurable case folding", () => {
    const tokenizer = new BertWordPieceTokenizer(vocabulary, {
      ...config,
      doLowerCase: true,
    });

    expect(tokenizer.encode("TechNews, Hello!").inputIds).toEqual([
      3, 11, 12, 14, 13, 17, 4,
    ]);
  });

  test("uses UNK for an indivisible token instead of emitting plausible partial ids", () => {
    const tokenizer = new BertWordPieceTokenizer(vocabulary, config);

    expect(tokenizer.encode("untrained-token").inputIds).toEqual([
      3, 2, 2, 2, 4,
    ]);
  });

  test("truncates WordPiece tokens from the right before adding CLS and SEP", () => {
    const tokenizer = new BertWordPieceTokenizer(vocabulary, config);

    expect(tokenizer.encode("台灣咖啡世界台灣").inputIds).toEqual([
      3, 6, 7, 8, 9, 15, 16, 4,
    ]);
  });

  test("pads a batch to its longest encoded sequence", () => {
    const tokenizer = new BertWordPieceTokenizer(vocabulary, config);

    expect(tokenizer.encodeBatch(["台", "台灣"])).toEqual({
      attentionMask: [1, 1, 1, 0, 1, 1, 1, 1],
      batchSize: 2,
      inputIds: [3, 6, 4, 0, 3, 6, 7, 4],
      sequenceLength: 4,
      tokenTypeIds: [0, 0, 0, 0, 0, 0, 0, 0],
    });
  });
});
