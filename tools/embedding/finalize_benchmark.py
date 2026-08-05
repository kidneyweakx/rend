#!/usr/bin/env python3
"""Merge only externally measured Phase 0 rows into an on-device benchmark report."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ARCHIVE_SUFFIXES = {".aab", ".apk", ".ipa"}
EXPECTED_ROWS = {
    "background_batch_power",
    "batch_60_wall_ms",
    "cold_session_create_p95_ms",
    "compressed_download_increment_bytes",
    "corpus_embedding_p95_ms",
    "golden_wilson_lower_percent",
    "model_tokenizer_install_bytes",
    "peak_additional_rss_bytes",
    "visible_long_frames",
    "worst_case_420_ms",
}
THRESHOLDS: dict[str, tuple[str, float | bool] | None] = {
    "background_batch_power": None,
    "batch_60_wall_ms": ("max", 4_000),
    "cold_session_create_p95_ms": ("max", 2_000),
    "compressed_download_increment_bytes": ("max", 45 * 1024 * 1024),
    "corpus_embedding_p95_ms": ("max", 75),
    "golden_wilson_lower_percent": ("min", 75),
    "model_tokenizer_install_bytes": ("max", 35 * 1024 * 1024),
    "peak_additional_rss_bytes": ("max", 150 * 1024 * 1024),
    "visible_long_frames": ("false", False),
    "worst_case_420_ms": ("max", 200),
}
UNITS = {
    "background_batch_power": "battery_percent_per_hour",
    "batch_60_wall_ms": "milliseconds",
    "cold_session_create_p95_ms": "milliseconds",
    "compressed_download_increment_bytes": "bytes",
    "corpus_embedding_p95_ms": "milliseconds",
    "golden_wilson_lower_percent": "percent",
    "model_tokenizer_install_bytes": "bytes",
    "peak_additional_rss_bytes": "bytes",
    "visible_long_frames": "boolean",
    "worst_case_420_ms": "milliseconds",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_report(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if value.get("schemaVersion") != 1 or not isinstance(value.get("rows"), dict):
        raise ValueError("Device report does not match benchmark schema version 1")
    device = value.get("device")
    if (
        not isinstance(device, dict)
        or device.get("physicalDevice") is not True
        or device.get("os") not in {"ios", "android"}
        or not isinstance(device.get("hardwareIdentifier"), str)
        or not device["hardwareIdentifier"].strip()
    ):
        raise ValueError("Device report lacks physical-device identity evidence")
    actual_rows = set(value["rows"])
    if actual_rows != EXPECTED_ROWS:
        raise ValueError(
            f"Device report rows differ: missing={sorted(EXPECTED_ROWS - actual_rows)}, "
            f"extra={sorted(actual_rows - EXPECTED_ROWS)}"
        )
    if (
        not isinstance(value.get("modelVersion"), str)
        or not value["modelVersion"].strip()
        or not isinstance(value.get("startedAt"), str)
        or not value["startedAt"].strip()
        or not isinstance(value.get("finishedAt"), str)
        or not value["finishedAt"].strip()
    ):
        raise ValueError("Device report lacks completed-run identity and timestamps")
    for row_id, row in value["rows"].items():
        if not isinstance(row, dict) or row.get("status") not in {
            "failed",
            "measured",
            "unmeasured",
        }:
            raise ValueError(f"Device report row {row_id} has an invalid status")
        if row["status"] != "measured":
            if not isinstance(row.get("reason"), str) or not row["reason"].strip():
                raise ValueError(f"Device report row {row_id} lacks a failure reason")
            continue
        measured_value = row.get("value")
        if isinstance(measured_value, bool):
            valid_value = row_id == "visible_long_frames"
        else:
            valid_value = isinstance(measured_value, (int, float)) and math.isfinite(
                measured_value
            )
        if (
            not valid_value
            or row.get("unit") != UNITS[row_id]
            or not isinstance(row.get("sampleCount"), int)
            or isinstance(row.get("sampleCount"), bool)
            or row["sampleCount"] < 1
            or not isinstance(row.get("method"), str)
            or not row["method"].strip()
            or not isinstance(row.get("evidence"), dict)
            or row.get("passes") != pass_result(row_id, measured_value)
        ):
            raise ValueError(f"Device report row {row_id} lacks valid measured evidence")
    return value


def pass_result(row_id: str, value: float | bool) -> bool | None:
    threshold = THRESHOLDS[row_id]
    if threshold is None:
        return None
    comparison, limit = threshold
    if comparison == "false":
        return value is False
    if isinstance(value, bool) or not math.isfinite(value):
        raise ValueError(f"{row_id} requires a finite numeric value")
    return value <= limit if comparison == "max" else value >= limit


def measured_row(
    row_id: str,
    *,
    value: float | bool,
    unit: str,
    method: str,
    evidence: dict[str, Any],
    sample_count: int,
) -> dict[str, Any]:
    if sample_count < 1 or not method.strip():
        raise ValueError(f"{row_id} lacks real measurement provenance")
    return {
        "evidence": evidence,
        "method": method,
        "passes": pass_result(row_id, value),
        "sampleCount": sample_count,
        "status": "measured",
        "unit": unit,
        "value": value,
    }


def merge_archive_delta(report: dict[str, Any], baseline: Path, candidate: Path) -> None:
    for label, path in (("baseline", baseline), ("candidate", candidate)):
        if not path.is_file():
            raise FileNotFoundError(f"{label} release archive is missing: {path}")
        if path.suffix.lower() not in ARCHIVE_SUFFIXES:
            raise ValueError(f"{label} must be a compressed .ipa, .apk, or .aab release archive")
    if baseline.suffix.lower() != candidate.suffix.lower():
        raise ValueError("Baseline and candidate archives must use the same package format")
    report_os = report.get("device", {}).get("os")
    expected_suffixes = {"ios": {".ipa"}, "android": {".apk", ".aab"}}.get(report_os)
    if expected_suffixes is None or candidate.suffix.lower() not in expected_suffixes:
        raise ValueError("Release archive format does not match the measured device platform")
    baseline_bytes = baseline.stat().st_size
    candidate_bytes = candidate.stat().st_size
    increment = candidate_bytes - baseline_bytes
    if increment <= 0:
        raise ValueError(
            "Candidate compressed archive is not larger than baseline; the pair cannot prove a positive "
            "runtime + artifact increment"
        )
    baseline_sha = sha256(baseline)
    candidate_sha = sha256(candidate)
    if baseline_sha == candidate_sha:
        raise ValueError("Baseline and candidate archives are byte-identical")
    report["rows"]["compressed_download_increment_bytes"] = measured_row(
        "compressed_download_increment_bytes",
        value=increment,
        unit="bytes",
        method="candidate compressed release archive bytes minus matched baseline archive bytes",
        sample_count=2,
        evidence={
            "archiveFormat": candidate.suffix.lower(),
            "baselineByteSize": baseline_bytes,
            "baselineFile": baseline.name,
            "baselineSha256": baseline_sha,
            "candidateByteSize": candidate_bytes,
            "candidateFile": candidate.name,
            "candidateSha256": candidate_sha,
        },
    )


def merge_power(
    report: dict[str, Any],
    increment: float,
    baseline_evidence: Path,
    inference_evidence: Path,
    workload_evidence: Path,
    method: str,
) -> None:
    if not math.isfinite(increment) or increment < 0:
        raise ValueError("Power increment must be a finite, non-negative measured value")
    for label, path in (
        ("baseline", baseline_evidence),
        ("inference", inference_evidence),
        ("workload", workload_evidence),
    ):
        if not path.is_file() or path.stat().st_size < 1:
            raise FileNotFoundError(f"Power {label} evidence must be a non-empty measured file")
    workload = json.loads(workload_evidence.read_text(encoding="utf-8"))
    if (
        workload.get("status") != "complete"
        or workload.get("schemaVersion") != 1
        or workload.get("modelVersion") != report.get("modelVersion")
        or workload.get("postCountPerBatch") != 60
        or workload.get("configuredDurationMs") != 60 * 60 * 1_000
        or not isinstance(workload.get("actualDurationMs"), (int, float))
        or workload["actualDurationMs"] < workload["configuredDurationMs"]
        or not isinstance(workload.get("batchCount"), int)
        or workload["batchCount"] < 1
        or workload.get("physicalDevice") is not True
        or workload.get("hardwareIdentifier")
        != report.get("device", {}).get("hardwareIdentifier")
        or workload.get("os") != report.get("device", {}).get("os")
    ):
        raise ValueError("Power workload evidence is not a completed measured one-hour run")
    report["rows"]["background_batch_power"] = measured_row(
        "background_batch_power",
        value=increment,
        unit="battery_percent_per_hour",
        method=method,
        sample_count=1,
        evidence={
            "baselineEvidenceByteSize": baseline_evidence.stat().st_size,
            "baselineEvidenceFile": baseline_evidence.name,
            "baselineEvidenceSha256": sha256(baseline_evidence),
            "inferenceEvidenceByteSize": inference_evidence.stat().st_size,
            "inferenceEvidenceFile": inference_evidence.name,
            "inferenceEvidenceSha256": sha256(inference_evidence),
            "workloadBatchCount": workload["batchCount"],
            "workloadDurationMs": workload["actualDurationMs"],
            "workloadEvidenceFile": workload_evidence.name,
            "workloadEvidenceSha256": sha256(workload_evidence),
        },
    )


def write_json_atomic(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def print_table(report: dict[str, Any]) -> None:
    print("row\tstatus\tvalue\tpasses")
    for row_id in sorted(EXPECTED_ROWS):
        row = report["rows"][row_id]
        value = row.get("value", "UNMEASURED")
        passes = row.get("passes", "UNMEASURED")
        print(f"{row_id}\t{row.get('status')}\t{value}\t{passes}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device-report", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--baseline-app", type=Path)
    parser.add_argument("--candidate-app", type=Path)
    parser.add_argument("--power-increment-percent-per-hour", type=float)
    parser.add_argument("--power-baseline-evidence", type=Path)
    parser.add_argument("--power-inference-evidence", type=Path)
    parser.add_argument("--power-workload-evidence", type=Path)
    parser.add_argument("--power-method")
    parser.add_argument(
        "--allow-incomplete",
        action="store_true",
        help="Write and print an incomplete report instead of exiting 2",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    archive_args = (args.baseline_app, args.candidate_app)
    if any(archive_args) and not all(archive_args):
        raise ValueError("--baseline-app and --candidate-app are required together")
    power_args = (
        args.power_increment_percent_per_hour,
        args.power_baseline_evidence,
        args.power_inference_evidence,
        args.power_workload_evidence,
        args.power_method,
    )
    if any(value is not None for value in power_args) and not all(
        value is not None for value in power_args
    ):
        raise ValueError(
            "all power value, baseline, inference, workload, and method arguments are required together"
        )

    report = read_report(args.device_report.resolve())
    if all(archive_args):
        merge_archive_delta(report, args.baseline_app.resolve(), args.candidate_app.resolve())
    if all(value is not None for value in power_args):
        merge_power(
            report,
            args.power_increment_percent_per_hour,
            args.power_baseline_evidence.resolve(),
            args.power_inference_evidence.resolve(),
            args.power_workload_evidence.resolve(),
            args.power_method,
        )
    report["finalizedAt"] = datetime.now(timezone.utc).isoformat()
    write_json_atomic(args.output.resolve(), report)
    print_table(report)
    print(f"report\t{args.output.resolve()}")

    incomplete = [
        row_id
        for row_id, row in report["rows"].items()
        if row.get("status") != "measured"
    ]
    failed = [
        row_id
        for row_id, row in report["rows"].items()
        if row.get("status") == "measured" and row.get("passes") is False
    ]
    if incomplete and not args.allow_incomplete:
        print(f"UNMEASURED rows: {', '.join(sorted(incomplete))}", file=sys.stderr)
        return 2
    if failed:
        print(f"FAILED gate rows: {', '.join(sorted(failed))}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
