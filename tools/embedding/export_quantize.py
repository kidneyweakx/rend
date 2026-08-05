#!/usr/bin/env python3
"""Export pinned BGE Chinese embeddings to INT8 ONNX, then package as mobile ORT."""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
import os
import platform
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from generate_tokenizer_reference import (
    MAX_INPUT_TOKENS,
    MODEL_ID,
    MODEL_REVISION,
    MODEL_VERSION,
    QUERY_INSTRUCTION,
    TOKENIZER_VERSION,
    canonical_json_bytes,
    generate_reference_with_tokenizer,
)

EXPECTED_PYTHON = (3, 11, 14)
EXPECTED_PACKAGES = {
    "certifi": "2026.7.22",
    "charset-normalizer": "3.4.9",
    "coloredlogs": "15.0.1",
    "filelock": "3.32.2",
    "flatbuffers": "25.12.19",
    "fsspec": "2026.7.0",
    "huggingface-hub": "0.26.3",
    "humanfriendly": "10.0",
    "idna": "3.18",
    "jinja2": "3.1.6",
    "markupsafe": "3.0.3",
    "mpmath": "1.3.0",
    "networkx": "3.6.1",
    "numpy": "1.26.4",
    "onnx": "1.17.0",
    "onnxruntime": "1.20.1",
    "packaging": "26.3",
    "protobuf": "7.35.1",
    "pyyaml": "6.0.3",
    "regex": "2026.7.19",
    "requests": "2.34.2",
    "safetensors": "0.4.5",
    "sympy": "1.13.1",
    "tokenizers": "0.20.3",
    "torch": "2.5.1",
    "tqdm": "4.70.0",
    "transformers": "4.46.3",
    "typing-extensions": "4.16.0",
    "urllib3": "2.7.0",
}
INSTALL_BUDGET_BYTES = 35 * 1024 * 1024
GOLDEN_MINIMUM_PAIRS = 200
GOLDEN_MINIMUM_HARD_NEGATIVES = 60
GOLDEN_MINIMUM_WILSON_LOWER = 0.75
EMBEDDING_DIMENSION = 512
PUBLISHED_FILES = (
    "model.int8.ort",
    "vocab.txt",
    "tokenizer_config.json",
    "required_operators_and_types.config",
    "tokenizer-reference.json",
    "export-record.json",
    "manifest.json",
)
DEPRECATED_PUBLISHED_FILES = ("model.int8.onnx",)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def package_versions() -> dict[str, str]:
    versions: dict[str, str] = {}
    missing: list[str] = []
    for name in EXPECTED_PACKAGES:
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            missing.append(name)
    if missing:
        raise RuntimeError(
            "Pinned exporter packages are not installed: "
            f"{', '.join(missing)}. Install tools/embedding/requirements.lock in .venv."
        )
    mismatches = {
        name: {"expected": EXPECTED_PACKAGES[name], "actual": actual}
        for name, actual in versions.items()
        if actual != EXPECTED_PACKAGES[name]
    }
    if mismatches:
        raise RuntimeError(f"Pinned package mismatch: {json.dumps(mismatches, sort_keys=True)}")
    return versions


def assert_toolchain() -> dict[str, str]:
    actual_python = sys.version_info[:3]
    if actual_python != EXPECTED_PYTHON:
        raise RuntimeError(
            f"Python must be {'.'.join(map(str, EXPECTED_PYTHON))}; "
            f"running {'.'.join(map(str, actual_python))}"
        )
    return {
        "python": platform.python_version(),
        **package_versions(),
    }


def download_snapshot(destination: Path) -> Path:
    from huggingface_hub import snapshot_download

    snapshot_download(
        repo_id=MODEL_ID,
        revision=MODEL_REVISION,
        local_dir=destination,
        allow_patterns=[
            "config.json",
            "model.safetensors",
            "special_tokens_map.json",
            "tokenizer.json",
            "tokenizer_config.json",
            "vocab.txt",
        ],
    )
    return destination


def validate_source(source_dir: Path) -> None:
    required = (
        "config.json",
        "model.safetensors",
        "special_tokens_map.json",
        "tokenizer_config.json",
        "vocab.txt",
    )
    missing = [name for name in required if not (source_dir / name).is_file()]
    if missing:
        raise FileNotFoundError(f"Pinned model snapshot is missing: {', '.join(missing)}")

    config = json.loads((source_dir / "config.json").read_text(encoding="utf-8"))
    expected = {
        "architectures": ["BertModel"],
        "hidden_size": EMBEDDING_DIMENSION,
        "max_position_embeddings": MAX_INPUT_TOKENS,
        "model_type": "bert",
        "num_attention_heads": 8,
        "num_hidden_layers": 4,
        "vocab_size": 21128,
    }
    changed = {
        key: {"expected": expected_value, "actual": config.get(key)}
        for key, expected_value in expected.items()
        if config.get(key) != expected_value
    }
    if changed:
        raise RuntimeError(f"Pinned model architecture changed: {json.dumps(changed, sort_keys=True)}")


def export_fp32(source_dir: Path, output_path: Path) -> None:
    import torch
    import torch.nn.functional as functional
    from transformers import AutoModel

    torch.manual_seed(0)
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    model = AutoModel.from_pretrained(
        source_dir,
        local_files_only=True,
        use_safetensors=True,
    )
    model.eval()

    class NormalizedClsEmbedding(torch.nn.Module):
        def __init__(self, transformer: torch.nn.Module) -> None:
            super().__init__()
            self.transformer = transformer

        def forward(
            self,
            input_ids: torch.Tensor,
            attention_mask: torch.Tensor,
            token_type_ids: torch.Tensor,
        ) -> torch.Tensor:
            output = self.transformer(
                input_ids=input_ids,
                attention_mask=attention_mask,
                token_type_ids=token_type_ids,
                return_dict=False,
            )[0]
            return functional.normalize(output[:, 0, :], p=2, dim=1)

    wrapper = NormalizedClsEmbedding(model)
    example = (
        torch.tensor([[101, 791, 1921, 102]], dtype=torch.int64),
        torch.tensor([[1, 1, 1, 1]], dtype=torch.int64),
        torch.tensor([[0, 0, 0, 0]], dtype=torch.int64),
    )
    with torch.inference_mode():
        torch.onnx.export(
            wrapper,
            example,
            output_path,
            input_names=["input_ids", "attention_mask", "token_type_ids"],
            output_names=["embedding"],
            dynamic_axes={
                "input_ids": {0: "batch", 1: "sequence"},
                "attention_mask": {0: "batch", 1: "sequence"},
                "token_type_ids": {0: "batch", 1: "sequence"},
                "embedding": {0: "batch"},
            },
            do_constant_folding=True,
            dynamo=False,
            opset_version=17,
        )


def quantize_int8(fp32_path: Path, int8_path: Path) -> None:
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(
        model_input=fp32_path,
        model_output=int8_path,
        op_types_to_quantize=["Gather", "MatMul"],
        per_channel=True,
        reduce_range=False,
        weight_type=QuantType.QInt8,
        extra_options={
            "MatMulConstBOnly": True,
            "WeightSymmetric": True,
        },
    )


def inspect_onnx(path: Path) -> dict[str, Any]:
    import numpy as np
    import onnx
    from onnx import TensorProto, numpy_helper

    model = onnx.load(path)
    onnx.checker.check_model(model)
    type_bytes: dict[str, int] = {}
    for initializer in model.graph.initializer:
        array = np.asarray(numpy_helper.to_array(initializer))
        name = TensorProto.DataType.Name(initializer.data_type)
        type_bytes[name] = type_bytes.get(name, 0) + int(array.nbytes)
    quantized_bytes = type_bytes.get("INT8", 0) + type_bytes.get("UINT8", 0)
    if quantized_bytes == 0:
        raise RuntimeError("Quantized graph contains no INT8/UINT8 initializer bytes")
    return {
        "initializerBytesByType": dict(sorted(type_bytes.items())),
        "nodeTypes": sorted({node.op_type for node in model.graph.node}),
        "quantizedInitializerBytes": quantized_bytes,
    }


def create_ort_artifact_and_reduced_ops_config(
    int8_onnx_path: Path,
    artifact_path: Path,
    reduced_ops_path: Path,
) -> dict[str, Any]:
    from onnxruntime.tools.convert_onnx_models_to_ort import (
        OptimizationStyle,
        convert_onnx_models_to_ort,
    )

    conversion_dir = artifact_path.parent / "ort-conversion"
    conversion_dir.mkdir()
    convert_onnx_models_to_ort(
        int8_onnx_path,
        output_dir=conversion_dir,
        optimization_styles=[OptimizationStyle.Fixed],
        target_platform="arm",
        enable_type_reduction=True,
    )
    converted_artifacts = list(conversion_dir.glob("*.ort"))
    configs = list(conversion_dir.glob("*.config"))
    if len(converted_artifacts) != 1 or len(configs) != 1:
        raise RuntimeError(
            "ORT conversion must produce exactly one artifact and one reduced-ops config; "
            f"got {len(converted_artifacts)} artifacts and {len(configs)} configs"
        )
    shutil.copyfile(converted_artifacts[0], artifact_path)
    shutil.copyfile(configs[0], reduced_ops_path)
    config_lines = reduced_ops_path.read_text(encoding="utf-8").splitlines()
    if len(config_lines) < 3 or config_lines[0] != "# Generated from model/s:":
        raise RuntimeError("Reduced-ops config has an unexpected header")
    reduced_ops_path.write_text(
        "\n".join(["# Generated from model/s:", f"# - {artifact_path.name}", *config_lines[2:]])
        + "\n",
        encoding="utf-8",
    )
    if artifact_path.stat().st_size < 1 or reduced_ops_path.stat().st_size < 1:
        raise RuntimeError("ORT conversion produced an empty artifact or reduced-ops config")
    return {
        "byteSize": reduced_ops_path.stat().st_size,
        "configFile": reduced_ops_path.name,
        "enableTypeReduction": True,
        "optimizationStyle": "Fixed",
        "sha256": sha256(reduced_ops_path),
        "targetPlatform": "arm",
    }


def iter_batches(values: list[str], size: int) -> Iterable[list[str]]:
    for offset in range(0, len(values), size):
        yield values[offset : offset + size]


def embed_texts(session: Any, tokenizer: Any, texts: list[str], query: bool) -> list[Any]:
    import numpy as np

    outputs = []
    for batch in iter_batches(texts, 16):
        prepared = [f"{QUERY_INSTRUCTION}{text}" for text in batch] if query else batch
        encoded = tokenizer(
            prepared,
            add_special_tokens=True,
            max_length=MAX_INPUT_TOKENS,
            padding=True,
            return_tensors="np",
            truncation=True,
        )
        feeds = {
            "input_ids": encoded["input_ids"].astype(np.int64, copy=False),
            "attention_mask": encoded["attention_mask"].astype(np.int64, copy=False),
            "token_type_ids": encoded["token_type_ids"].astype(np.int64, copy=False),
        }
        embedding = session.run(["embedding"], feeds)[0]
        if embedding.shape != (len(batch), EMBEDDING_DIMENSION):
            raise RuntimeError(f"Unexpected embedding shape {embedding.shape}")
        outputs.extend(embedding)
    return outputs


def golden_agreement(model_path: Path, tokenizer: Any, golden_path: Path) -> dict[str, Any]:
    import numpy as np
    import onnxruntime as ort

    fixtures = json.loads(golden_path.read_text(encoding="utf-8"))
    pairs = fixtures["pairs"]
    if len(pairs) < GOLDEN_MINIMUM_PAIRS:
        raise RuntimeError(
            f"Golden corpus has {len(pairs)} pairs; at least {GOLDEN_MINIMUM_PAIRS} are required"
        )
    hard_negative_ids = {
        pair["id"]
        for pair in pairs
        if "hard-negative" in pair.get("coverage", [])
    }
    if len(hard_negative_ids) < GOLDEN_MINIMUM_HARD_NEGATIVES:
        raise RuntimeError(
            f"Golden corpus has {len(hard_negative_ids)} hard negatives; "
            f"at least {GOLDEN_MINIMUM_HARD_NEGATIVES} are required"
        )
    session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    anchors = embed_texts(session, tokenizer, [pair["anchor"] for pair in pairs], query=True)
    positives = embed_texts(session, tokenizer, [pair["positive"] for pair in pairs], query=False)
    negatives = embed_texts(session, tokenizer, [pair["negative"] for pair in pairs], query=False)
    agreements = 0
    failed_pair_ids: list[str] = []
    margins: list[float] = []
    for pair, anchor, positive, negative in zip(
        pairs, anchors, positives, negatives, strict=True
    ):
        positive_score = float(np.dot(anchor, positive))
        negative_score = float(np.dot(anchor, negative))
        margin = positive_score - negative_score
        margins.append(margin)
        if margin > 0:
            agreements += 1
        else:
            failed_pair_ids.append(pair["id"])
    agreement = agreements / len(pairs)
    hard_negative_failures = sum(
        pair_id in hard_negative_ids for pair_id in failed_pair_ids
    )
    hard_negative_agreements = len(hard_negative_ids) - hard_negative_failures
    z = 1.959963984540054
    z_squared = z * z
    denominator = 1 + z_squared / len(pairs)
    center = agreement + z_squared / (2 * len(pairs))
    margin = z * math.sqrt(
        (agreement * (1 - agreement) + z_squared / (4 * len(pairs))) / len(pairs)
    )
    wilson_lower = (center - margin) / denominator
    return {
        "agreement": agreement,
        "agreedPairs": agreements,
        "confidenceLevel": 0.95,
        "failedPairIds": failed_pair_ids,
        "hardNegativeAgreedPairs": hard_negative_agreements,
        "hardNegativeAgreement": hard_negative_agreements / len(hard_negative_ids),
        "hardNegativePairCount": len(hard_negative_ids),
        "minimumHardNegativePairCount": GOLDEN_MINIMUM_HARD_NEGATIVES,
        "minimumPairCount": GOLDEN_MINIMUM_PAIRS,
        "minimumWilsonLowerRequired": GOLDEN_MINIMUM_WILSON_LOWER,
        "pairCount": len(pairs),
        "passes": wilson_lower >= GOLDEN_MINIMUM_WILSON_LOWER,
        "minimumMargin": min(margins),
        "wilsonLower": wilson_lower,
    }


def build_manifest(
    artifact_path: Path,
    vocabulary_path: Path,
    tokenizer_config_path: Path,
    toolchain: dict[str, str],
    graph: dict[str, Any],
    golden: dict[str, Any],
    reduced_runtime: dict[str, Any],
) -> dict[str, Any]:
    artifact_size = artifact_path.stat().st_size
    vocabulary_size = vocabulary_path.stat().st_size
    config_size = tokenizer_config_path.stat().st_size
    install_size = artifact_size + vocabulary_size + config_size
    return {
        "schemaVersion": 1,
        "buildStatus": "ready",
        "model": {
            "id": MODEL_ID,
            "sourceRevision": MODEL_REVISION,
            "version": MODEL_VERSION,
            "embeddingDimension": EMBEDDING_DIMENSION,
            "pooling": "normalized_cls",
        },
        "artifact": {
            "format": "ort",
            "file": artifact_path.name,
            "sha256": sha256(artifact_path),
            "byteSize": artifact_size,
            "graph": graph,
        },
        "tokenizer": {
            "version": TOKENIZER_VERSION,
            "modelVersion": MODEL_VERSION,
            "vocabularyFile": vocabulary_path.name,
            "vocabularySha256": sha256(vocabulary_path),
            "vocabularyByteSize": vocabulary_size,
            "configFile": tokenizer_config_path.name,
            "configSha256": sha256(tokenizer_config_path),
            "configByteSize": config_size,
            "normalization": {
                "cleanText": True,
                "doLowerCase": False,
                "stripAccents": False,
                "tokenizeChineseChars": True,
                "unicodeNormalization": "none",
            },
            "truncation": {
                "unit": "wordpiece_tokens",
                "direction": "right",
                "maxInputTokens": MAX_INPUT_TOKENS,
                "contentTokenLimit": MAX_INPUT_TOKENS - 2,
                "addSpecialTokens": True,
            },
            "queryInstruction": QUERY_INSTRUCTION,
        },
        "export": {
            "script": "tools/embedding/export_quantize.py",
            "scriptSha256": sha256(Path(__file__).resolve()),
            "requirements": "tools/embedding/requirements.lock",
            "requirementsSha256": sha256(Path(__file__).resolve().parent / "requirements.lock"),
            "record": "export-record.json",
            "quantization": {
                "format": "QOperator",
                "operators": ["Gather", "MatMul"],
                "perChannel": True,
                "weightType": "QInt8",
                "activationType": "QUInt8",
                "reduceRange": False,
                "matMulConstBOnly": True,
                "weightSymmetric": True,
            },
            "reducedRuntime": reduced_runtime,
        },
        "license": {
            "name": "MIT",
            "source": f"https://huggingface.co/{MODEL_ID}",
            "attribution": (
                "BAAI FlagEmbedding — Shitao Xiao, Zheng Liu, Peitian Zhang, "
                "and Niklas Muennighoff"
            ),
            "notice": "tools/embedding/NOTICE.md",
        },
        "gate": {
            "installBudgetBytes": INSTALL_BUDGET_BYTES,
            "measuredInstallBytes": install_size,
            "passesInstallBudget": install_size <= INSTALL_BUDGET_BYTES,
            "goldenPairwise": golden,
        },
        "toolchain": toolchain,
    }


def write_record(path: Path, value: dict[str, Any]) -> None:
    path.write_bytes(canonical_json_bytes(value))


def publish(staging: Path, target: Path) -> None:
    target.mkdir(parents=True, exist_ok=True)
    for file_name in PUBLISHED_FILES:
        source = staging / file_name
        temporary = target / f".{file_name}.tmp"
        shutil.copyfile(source, temporary)
        os.replace(temporary, target / file_name)
    for file_name in DEPRECATED_PUBLISHED_FILES:
        deprecated = target / file_name
        if deprecated.exists():
            deprecated.unlink()


def parse_args() -> argparse.Namespace:
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source-dir",
        type=Path,
        help="Existing pinned Hugging Face snapshot; skips network access",
    )
    parser.add_argument(
        "--reuse-quantized-onnx",
        type=Path,
        help="Re-gate and package an already-exported INT8 ONNX artifact without source weights",
    )
    parser.add_argument(
        "--reuse-vocabulary",
        type=Path,
        help="Pinned vocab.txt paired with --reuse-quantized-onnx",
    )
    parser.add_argument(
        "--regate-published",
        action="store_true",
        help=(
            "Re-run tokenizer and golden gates against the checksum-verified artifact already "
            "in --output-dir without claiming to re-export model weights"
        ),
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=repo_root / "apps/mobile/libs/ml/artifacts/bge-small-zh-v1.5-int8",
    )
    parser.add_argument(
        "--golden",
        type=Path,
        default=repo_root / "apps/mobile/libs/ml/fixtures/golden-pairs.json",
    )
    parser.add_argument(
        "--tokenizer-corpus",
        type=Path,
        default=repo_root / "apps/mobile/libs/ml/fixtures/tokenizer-corpus.json",
    )
    return parser.parse_args()


def run(args: argparse.Namespace, record_path: Path) -> int:
    toolchain = assert_toolchain()
    output_dir = args.output_dir.resolve()
    golden_path = args.golden.resolve()
    corpus_path = args.tokenizer_corpus.resolve()

    with tempfile.TemporaryDirectory(prefix="embedding-export-") as temporary_directory:
        staging = Path(temporary_directory)
        reuse = args.reuse_quantized_onnx is not None
        regate = args.regate_published
        source_dir: Path | None = None
        if regate:
            if args.source_dir is not None or reuse or args.reuse_vocabulary is not None:
                raise ValueError(
                    "--regate-published cannot be combined with source or reused ONNX arguments"
                )
        elif reuse:
            if args.source_dir is not None:
                raise ValueError("--source-dir and --reuse-quantized-onnx are mutually exclusive")
            if args.reuse_vocabulary is None:
                raise ValueError("--reuse-vocabulary is required with --reuse-quantized-onnx")
        else:
            if args.reuse_vocabulary is not None:
                raise ValueError("--reuse-vocabulary requires --reuse-quantized-onnx")
            source_dir = args.source_dir.resolve() if args.source_dir else staging / "source"
            if args.source_dir is None:
                download_snapshot(source_dir)
            validate_source(source_dir)

        fp32_path = staging / "model.fp32.onnx"
        int8_path = staging / "model.int8.onnx"
        artifact_path = staging / "model.int8.ort"
        reduced_ops_path = staging / "required_operators_and_types.config"
        vocabulary_path = staging / "vocab.txt"
        tokenizer_config_path = staging / "tokenizer_config.json"
        reference_path = staging / "tokenizer-reference.json"

        prior_record: dict[str, Any] | None = None
        artifact_provenance: dict[str, Any] | None = None
        if regate:
            published_manifest_path = output_dir / "manifest.json"
            published_record_path = output_dir / "export-record.json"
            if not published_manifest_path.is_file() or not published_record_path.is_file():
                raise FileNotFoundError(
                    "--regate-published requires an existing manifest.json and export-record.json"
                )
            published_manifest = json.loads(published_manifest_path.read_text(encoding="utf-8"))
            prior_record = json.loads(published_record_path.read_text(encoding="utf-8"))
            prior_provenance = prior_record.get("artifactProvenance")
            if not isinstance(prior_provenance, dict):
                reused_sha = prior_record.get("reusedQuantizedOnnxSha256")
                if not isinstance(reused_sha, str) or len(reused_sha) != 64:
                    raise RuntimeError(
                        "Published export record lacks reusable artifact provenance"
                    )
                prior_provenance = {
                    "outputOrtSha256": published_manifest["artifact"]["sha256"],
                    "quantizedOnnxSha256": reused_sha,
                    "recordedAt": prior_record.get("recordedAt"),
                    "sourceMode": prior_record.get("sourceMode"),
                }
            if (
                prior_provenance.get("outputOrtSha256")
                != published_manifest["artifact"]["sha256"]
                or not isinstance(prior_provenance.get("quantizedOnnxSha256"), str)
                or len(prior_provenance["quantizedOnnxSha256"]) != 64
            ):
                raise RuntimeError("Published artifact provenance does not match the model bytes")
            artifact_provenance = prior_provenance
            if (
                published_manifest.get("buildStatus") != "ready"
                or published_manifest.get("model", {}).get("version") != MODEL_VERSION
                or published_manifest.get("model", {}).get("sourceRevision") != MODEL_REVISION
            ):
                raise RuntimeError("Published artifact identity does not match the pinned model")

            published_artifact = output_dir / published_manifest["artifact"]["file"]
            published_vocabulary = output_dir / published_manifest["tokenizer"]["vocabularyFile"]
            published_config = output_dir / published_manifest["tokenizer"]["configFile"]
            published_reduced_ops = (
                output_dir / published_manifest["export"]["reducedRuntime"]["configFile"]
            )
            expected_files = (
                (published_artifact, published_manifest["artifact"]["sha256"]),
                (published_vocabulary, published_manifest["tokenizer"]["vocabularySha256"]),
                (published_config, published_manifest["tokenizer"]["configSha256"]),
                (
                    published_reduced_ops,
                    published_manifest["export"]["reducedRuntime"]["sha256"],
                ),
            )
            for published_file, expected_sha256 in expected_files:
                if not published_file.is_file() or sha256(published_file) != expected_sha256:
                    raise RuntimeError(
                        f"Published artifact checksum mismatch before re-gate: {published_file.name}"
                    )

            shutil.copyfile(published_artifact, artifact_path)
            shutil.copyfile(published_vocabulary, vocabulary_path)
            shutil.copyfile(published_reduced_ops, reduced_ops_path)
            graph = published_manifest["artifact"]["graph"]
            reduced_runtime = published_manifest["export"]["reducedRuntime"]
            from transformers import BertTokenizer

            tokenizer = BertTokenizer(
                vocab_file=str(vocabulary_path),
                do_basic_tokenize=True,
                do_lower_case=False,
                model_max_length=MAX_INPUT_TOKENS,
                strip_accents=False,
                tokenize_chinese_chars=True,
            )
        elif reuse:
            reused_onnx = args.reuse_quantized_onnx.resolve()
            reused_vocabulary = args.reuse_vocabulary.resolve()
            if not reused_onnx.is_file() or not reused_vocabulary.is_file():
                raise FileNotFoundError("Reused ONNX and vocabulary inputs must both exist")
            shutil.copyfile(reused_onnx, int8_path)
            shutil.copyfile(reused_vocabulary, vocabulary_path)
            from transformers import BertTokenizer

            tokenizer = BertTokenizer(
                vocab_file=str(vocabulary_path),
                do_basic_tokenize=True,
                do_lower_case=False,
                model_max_length=MAX_INPUT_TOKENS,
                strip_accents=False,
                tokenize_chinese_chars=True,
            )
        else:
            if source_dir is None:
                raise AssertionError("Source directory was not initialized")
            export_fp32(source_dir, fp32_path)
            quantize_int8(fp32_path, int8_path)
            shutil.copyfile(source_dir / "vocab.txt", vocabulary_path)
            from transformers import AutoTokenizer

            tokenizer = AutoTokenizer.from_pretrained(
                source_dir,
                local_files_only=True,
                use_fast=False,
            )
        if not regate:
            graph = inspect_onnx(int8_path)
            reduced_runtime = create_ort_artifact_and_reduced_ops_config(
                int8_path,
                artifact_path,
                reduced_ops_path,
            )
            artifact_provenance = {
                "outputOrtSha256": sha256(artifact_path),
                "quantizedOnnxSha256": sha256(int8_path),
                "recordedAt": datetime.now(timezone.utc).isoformat(),
                "sourceMode": (
                    "reused_quantized_onnx"
                    if reuse
                    else "local_snapshot"
                    if args.source_dir
                    else "hugging_face_hub"
                ),
            }

        reference_result = generate_reference_with_tokenizer(
            tokenizer,
            vocabulary_path,
            corpus_path,
            golden_path,
            reference_path,
        )
        tokenizer_config_path.write_bytes(canonical_json_bytes(reference_result["config"]))
        golden = golden_agreement(artifact_path, tokenizer, golden_path)
        manifest = build_manifest(
            artifact_path,
            vocabulary_path,
            tokenizer_config_path,
            toolchain,
            graph,
            golden,
            reduced_runtime,
        )
        (staging / "manifest.json").write_bytes(canonical_json_bytes(manifest))

        observed = {
            "artifactByteSize": manifest["artifact"]["byteSize"],
            "artifactSha256": manifest["artifact"]["sha256"],
            "goldenAgreement": golden["agreement"],
            "goldenFailedPairIds": golden["failedPairIds"],
            "goldenHardNegativeAgreedPairs": golden["hardNegativeAgreedPairs"],
            "goldenHardNegativePairCount": golden["hardNegativePairCount"],
            "goldenPairCount": golden["pairCount"],
            "goldenWilsonLower": golden["wilsonLower"],
            "installByteSize": manifest["gate"]["measuredInstallBytes"],
            "reducedOpsConfigByteSize": reduced_runtime["byteSize"],
            "reducedOpsConfigSha256": reduced_runtime["sha256"],
            "tokenizerConfigSha256": manifest["tokenizer"]["configSha256"],
            "vocabularySha256": manifest["tokenizer"]["vocabularySha256"],
            "tokenizerReferenceCaseCount": reference_result["reference"]["caseCount"],
            "tokenizerReferenceSha256": sha256(reference_path),
        }
        passed = manifest["gate"]["passesInstallBudget"] and golden["passes"]
        record = {
            "schemaVersion": 1,
            "status": "passed" if passed else "rejected",
            "recordedAt": datetime.now(timezone.utc).isoformat(),
            "modelId": MODEL_ID,
            "modelRevision": MODEL_REVISION,
            "artifactProvenance": artifact_provenance,
            "sourceMode": (
                "reused_published_ort_for_regate"
                if regate
                else "reused_quantized_onnx"
                if reuse
                else "local_snapshot"
                if args.source_dir
                else "hugging_face_hub"
            ),
            "reusedQuantizedOnnxSha256": sha256(args.reuse_quantized_onnx.resolve()) if reuse else None,
            "upstreamExportRecord": (
                {
                    "recordedAt": prior_record.get("recordedAt"),
                    "sha256": sha256(output_dir / "export-record.json"),
                    "sourceMode": prior_record.get("sourceMode"),
                }
                if prior_record is not None
                else None
            ),
            "fixtureInputs": {
                "goldenSha256": sha256(golden_path),
                "tokenizerCorpusSha256": sha256(corpus_path),
            },
            "pipelineInputs": {
                "requirementsSha256": manifest["export"]["requirementsSha256"],
                "scriptSha256": manifest["export"]["scriptSha256"],
            },
            "quantization": manifest["export"]["quantization"],
            "toolchain": toolchain,
            "observed": observed,
        }
        write_record(record_path, record)
        write_record(staging / "export-record.json", record)
        print(json.dumps(observed, ensure_ascii=False, sort_keys=True))

        if not manifest["gate"]["passesInstallBudget"]:
            raise RuntimeError(
                f"Rejected: model + tokenizer is {observed['installByteSize']} bytes, "
                f"above the {INSTALL_BUDGET_BYTES}-byte gate"
            )
        if not golden["passes"]:
            raise RuntimeError(
                f"Rejected: golden 95% Wilson lower bound is {golden['wilsonLower']:.6f}, "
                f"below {GOLDEN_MINIMUM_WILSON_LOWER:.2f}"
            )
        publish(staging, output_dir)
    return 0


def main() -> int:
    args = parse_args()
    record_path = Path(__file__).resolve().parent / "run-record.json"
    if record_path.exists():
        record_path.unlink()
    try:
        return run(args, record_path)
    except Exception as error:
        if not record_path.exists():
            write_record(
                record_path,
                {
                    "schemaVersion": 1,
                    "status": "failed",
                    "recordedAt": datetime.now(timezone.utc).isoformat(),
                    "modelId": MODEL_ID,
                    "modelRevision": MODEL_REVISION,
                    "errorType": type(error).__name__,
                    "error": str(error),
                },
            )
        raise


if __name__ == "__main__":
    raise SystemExit(main())
