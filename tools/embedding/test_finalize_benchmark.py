from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import finalize_benchmark


def empty_report() -> dict:
    return {
        "device": {
            "hardwareIdentifier": "iPhone12,1",
            "os": "ios",
            "physicalDevice": True,
        },
        "modelVersion": "model-v1",
        "finishedAt": "2026-08-05T01:00:00Z",
        "schemaVersion": 1,
        "startedAt": "2026-08-05T00:00:00Z",
        "rows": {
            row_id: {"reason": "not_run", "status": "unmeasured"}
            for row_id in finalize_benchmark.EXPECTED_ROWS
        },
    }


class FinalizeBenchmarkTests(unittest.TestCase):
    def test_report_requires_physical_device_identity(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            report_path = Path(temporary) / "report.json"
            report = empty_report()
            report.pop("device")
            report_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "physical-device"):
                finalize_benchmark.read_report(report_path)

            report["device"] = {
                "hardwareIdentifier": "iPhone12,1",
                "os": "ios",
                "physicalDevice": True,
            }
            report_path.write_text(json.dumps(report), encoding="utf-8")
            self.assertEqual(
                finalize_benchmark.read_report(report_path)["device"]["hardwareIdentifier"],
                "iPhone12,1",
            )

    def test_report_rejects_measured_rows_without_real_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            report_path = Path(temporary) / "report.json"
            report = empty_report()
            report["rows"]["cold_session_create_p95_ms"] = {"status": "measured"}
            report_path.write_text(json.dumps(report), encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "valid measured evidence"):
                finalize_benchmark.read_report(report_path)

    def test_archive_delta_uses_observed_compressed_file_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            baseline = root / "baseline.ipa"
            candidate = root / "candidate.ipa"
            baseline.write_bytes(b"a" * 100)
            candidate.write_bytes(b"b" * 250)
            report = empty_report()

            finalize_benchmark.merge_archive_delta(report, baseline, candidate)

            row = report["rows"]["compressed_download_increment_bytes"]
            self.assertEqual(row["value"], 150)
            self.assertEqual(row["evidence"]["baselineByteSize"], 100)
            self.assertEqual(row["evidence"]["candidateByteSize"], 250)

    def test_power_requires_a_completed_measured_one_hour_workload(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            baseline = root / "idle.txt"
            inference = root / "inference.txt"
            workload = root / "workload.json"
            baseline.write_text("observed baseline", encoding="utf-8")
            inference.write_text("observed inference", encoding="utf-8")
            workload.write_text(
                json.dumps(
                    {
                        "actualDurationMs": 3_600_100,
                        "batchCount": 42,
                        "configuredDurationMs": 3_600_000,
                        "hardwareIdentifier": "iPhone12,1",
                        "modelVersion": "model-v1",
                        "os": "ios",
                        "physicalDevice": True,
                        "postCountPerBatch": 60,
                        "schemaVersion": 1,
                        "status": "complete",
                    }
                ),
                encoding="utf-8",
            )
            report = empty_report()

            finalize_benchmark.merge_power(
                report,
                1.25,
                baseline,
                inference,
                workload,
                "fixture measurement",
            )

            row = report["rows"]["background_batch_power"]
            self.assertEqual(row["value"], 1.25)
            self.assertEqual(row["evidence"]["workloadBatchCount"], 42)

            workload.write_text(
                json.dumps(
                    {
                        "actualDurationMs": 30_000,
                        "batchCount": 1,
                        "configuredDurationMs": 3_600_000,
                        "hardwareIdentifier": "iPhone12,1",
                        "modelVersion": "model-v1",
                        "os": "ios",
                        "physicalDevice": True,
                        "postCountPerBatch": 60,
                        "schemaVersion": 1,
                        "status": "aborted",
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "one-hour"):
                finalize_benchmark.merge_power(
                    empty_report(),
                    1.25,
                    baseline,
                    inference,
                    workload,
                    "fixture measurement",
                )


if __name__ == "__main__":
    unittest.main()
