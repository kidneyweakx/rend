#!/usr/bin/env python3
"""Generate literal Hugging Face token-id references for the TypeScript parity test."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

MODEL_ID = "BAAI/bge-small-zh-v1.5"
MODEL_REVISION = "7999e1d3359715c523056ef9478215996d62a620"
MODEL_VERSION = "bge-small-zh-v1.5-7999e1d-int8-v1"
TOKENIZER_VERSION = "bge-small-zh-v1.5-7999e1d-tokenizer-v1"
QUERY_INSTRUCTION = "为这个句子生成表示以用于检索相关文章："
MAX_INPUT_TOKENS = 512


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def canonical_json_bytes(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def resolved_tokenizer_config(tokenizer: Any) -> dict[str, Any]:
    basic = tokenizer.basic_tokenizer
    strip = basic.strip_accents
    if strip is None:
        strip = tokenizer.do_lower_case
    return {
        "cleanText": True,
        "clsToken": tokenizer.cls_token,
        "doBasicTokenize": True,
        "doLowerCase": bool(tokenizer.do_lower_case),
        "maskToken": tokenizer.mask_token,
        "maxInputCharsPerWord": int(tokenizer.wordpiece_tokenizer.max_input_chars_per_word),
        "modelMaxLength": MAX_INPUT_TOKENS,
        "neverSplit": sorted(basic.never_split or []),
        "padToken": tokenizer.pad_token,
        "sepToken": tokenizer.sep_token,
        "stripAccents": bool(strip),
        "tokenizeChineseChars": bool(basic.tokenize_chinese_chars),
        "unkToken": tokenizer.unk_token,
    }


def fixture_cases(corpus_path: Path, golden_path: Path) -> list[dict[str, str]]:
    corpus = read_json(corpus_path)
    golden = read_json(golden_path)
    cases: list[dict[str, str]] = []
    for item in corpus["cases"]:
        cases.append({"id": f"corpus:{item['id']}", "role": item["role"], "text": item["text"]})
    for pair in golden["pairs"]:
        cases.extend(
            [
                {"id": f"golden:{pair['id']}:anchor", "role": "query", "text": pair["anchor"]},
                {"id": f"golden:{pair['id']}:positive", "role": "document", "text": pair["positive"]},
                {"id": f"golden:{pair['id']}:negative", "role": "document", "text": pair["negative"]},
            ]
        )

    unique: dict[tuple[str, str], dict[str, str]] = {}
    for case in cases:
        unique.setdefault((case["role"], case["text"]), case)
    return list(unique.values())


def generate_reference_with_tokenizer(
    tokenizer: Any,
    vocabulary_path: Path,
    corpus_path: Path,
    golden_path: Path,
    output_path: Path,
) -> dict[str, Any]:
    if tokenizer.__class__.__name__ != "BertTokenizer":
        raise RuntimeError(f"Expected BertTokenizer, got {tokenizer.__class__.__name__}")

    config = resolved_tokenizer_config(tokenizer)
    expected = {
        "doLowerCase": False,
        "stripAccents": False,
        "tokenizeChineseChars": True,
    }
    for key, expected_value in expected.items():
        if config[key] != expected_value:
            raise RuntimeError(f"Source tokenizer changed {key}: expected {expected_value}, got {config[key]}")

    cases = []
    for case in fixture_cases(corpus_path, golden_path):
        prepared_text = (
            f"{QUERY_INSTRUCTION}{case['text']}" if case["role"] == "query" else case["text"]
        )
        encoded = tokenizer(
            prepared_text,
            add_special_tokens=True,
            max_length=MAX_INPUT_TOKENS,
            padding=False,
            truncation=True,
        )
        cases.append(
            {
                **case,
                "attentionMask": encoded["attention_mask"],
                "inputIds": encoded["input_ids"],
                "tokenTypeIds": encoded["token_type_ids"],
            }
        )

    vocabulary_sha256 = hashlib.sha256(vocabulary_path.read_bytes()).hexdigest()
    reference = {
        "schemaVersion": 1,
        "buildStatus": "ready",
        "modelId": MODEL_ID,
        "modelRevision": MODEL_REVISION,
        "modelVersion": MODEL_VERSION,
        "tokenizerVersion": TOKENIZER_VERSION,
        "vocabularySha256": vocabulary_sha256,
        "queryInstruction": QUERY_INSTRUCTION,
        "maxInputTokens": MAX_INPUT_TOKENS,
        "caseCount": len(cases),
        "cases": cases,
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(canonical_json_bytes(reference))
    return {"config": config, "reference": reference}


def generate_reference(
    source_dir: Path,
    corpus_path: Path,
    golden_path: Path,
    output_path: Path,
) -> dict[str, Any]:
    from transformers import AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(
        source_dir,
        local_files_only=True,
        use_fast=False,
    )
    return generate_reference_with_tokenizer(
        tokenizer,
        source_dir / "vocab.txt",
        corpus_path,
        golden_path,
        output_path,
    )


def parse_args() -> argparse.Namespace:
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, required=True)
    parser.add_argument(
        "--corpus",
        type=Path,
        default=repo_root / "apps/mobile/libs/ml/fixtures/tokenizer-corpus.json",
    )
    parser.add_argument(
        "--golden",
        type=Path,
        default=repo_root / "apps/mobile/libs/ml/fixtures/golden-pairs.json",
    )
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    result = generate_reference(
        args.source_dir.resolve(),
        args.corpus.resolve(),
        args.golden.resolve(),
        args.output.resolve(),
    )
    print(
        json.dumps(
            {
                "caseCount": result["reference"]["caseCount"],
                "output": str(args.output.resolve()),
                "vocabularySha256": result["reference"]["vocabularySha256"],
            },
            ensure_ascii=False,
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
