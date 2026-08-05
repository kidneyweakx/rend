import { describe, expect, test } from "bun:test";
import {
  createBenchmarkReport,
  gateRowIds,
  percentile95,
  recordMeasurement,
  wilsonLower95,
} from "./report";

const device = {
  appVersion: "1.0.0",
  deviceName: "fixture-device",
  hardwareIdentifier: "fixture-hardware",
  os: "ios" as const,
  osVersion: "test",
  physicalDevice: true as const,
};

describe("embedding benchmark report", () => {
  test("starts every gate row explicitly unmeasured without numeric stand-ins", () => {
    const report = createBenchmarkReport({
      device,
      modelVersion: "model-v1",
      now: () => new Date("2026-08-05T00:00:00.000Z"),
    });

    expect(gateRowIds()).toHaveLength(10);
    for (const row of Object.values(report.rows)) {
      expect(row).toEqual({ reason: "not_run", status: "unmeasured" });
      expect("value" in row).toBe(false);
    }
  });

  test("derives pass/fail only from a finite measured value and the fixed gate", () => {
    const report = createBenchmarkReport({ device, modelVersion: "model-v1" });
    recordMeasurement(report, "cold_session_create_p95_ms", {
      evidence: { samplesSha256: "observed" },
      method: "fresh ORT sessions after explicit release",
      sampleCount: 20,
      value: 1_999,
    });
    recordMeasurement(report, "visible_long_frames", {
      method: "human observation while scrolling during inference",
      sampleCount: 1,
      value: true,
    });

    expect(report.rows.cold_session_create_p95_ms).toMatchObject({
      passes: true,
      value: 1_999,
    });
    expect(report.rows.visible_long_frames).toMatchObject({
      passes: false,
      value: true,
    });
    expect(() =>
      recordMeasurement(report, "batch_60_wall_ms", {
        method: "invalid",
        sampleCount: 1,
        value: Number.NaN,
      }),
    ).toThrow("non-finite");
  });
});

describe("benchmark statistics", () => {
  test("uses nearest-rank p95 over actual samples", () => {
    expect(percentile95([10, 1, 3, 2, 4, 5, 6, 7, 8, 9])).toBe(10);
    expect(
      percentile95(Array.from({ length: 100 }, (_, index) => index + 1)),
    ).toBe(95);
  });

  test("computes the 95% Wilson lower bound used by the golden gate", () => {
    expect(wilsonLower95(160, 200)).toBeCloseTo(0.739145, 5);
    expect(wilsonLower95(170, 200)).toBeCloseTo(0.793942, 5);
  });
});
