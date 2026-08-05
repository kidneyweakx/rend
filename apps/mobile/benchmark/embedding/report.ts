export const EMBEDDING_GATE = {
  background_batch_power: {
    comparison: null,
    threshold: null,
    unit: "battery_percent_per_hour",
  },
  batch_60_wall_ms: {
    comparison: "max",
    threshold: 4_000,
    unit: "milliseconds",
  },
  cold_session_create_p95_ms: {
    comparison: "max",
    threshold: 2_000,
    unit: "milliseconds",
  },
  compressed_download_increment_bytes: {
    comparison: "max",
    threshold: 45 * 1024 * 1024,
    unit: "bytes",
  },
  corpus_embedding_p95_ms: {
    comparison: "max",
    threshold: 75,
    unit: "milliseconds",
  },
  golden_wilson_lower_percent: {
    comparison: "min",
    threshold: 75,
    unit: "percent",
  },
  model_tokenizer_install_bytes: {
    comparison: "max",
    threshold: 35 * 1024 * 1024,
    unit: "bytes",
  },
  peak_additional_rss_bytes: {
    comparison: "max",
    threshold: 150 * 1024 * 1024,
    unit: "bytes",
  },
  visible_long_frames: {
    comparison: "false",
    threshold: false,
    unit: "boolean",
  },
  worst_case_420_ms: {
    comparison: "max",
    threshold: 200,
    unit: "milliseconds",
  },
} as const;

export type GateRowId = keyof typeof EMBEDDING_GATE;
export type GateUnit = (typeof EMBEDDING_GATE)[GateRowId]["unit"];

export interface BenchmarkDevice {
  appVersion: string | null;
  deviceName: string | null;
  hardwareIdentifier: string;
  os: "android" | "ios";
  osVersion: string;
  physicalDevice: true;
}

export type GateRow =
  | {
      reason: string;
      status: "unmeasured";
    }
  | {
      reason: string;
      status: "failed";
    }
  | {
      evidence: Record<string, boolean | number | string | null>;
      method: string;
      passes: boolean | null;
      sampleCount: number;
      status: "measured";
      unit: GateUnit;
      value: boolean | number;
    };

export interface EmbeddingBenchmarkReport {
  device: BenchmarkDevice;
  finishedAt: string | null;
  modelVersion: string;
  rows: Record<GateRowId, GateRow>;
  schemaVersion: 1;
  startedAt: string;
}

const ROW_IDS = Object.keys(EMBEDDING_GATE) as GateRowId[];

export function createBenchmarkReport(input: {
  device: BenchmarkDevice;
  modelVersion: string;
  now?: () => Date;
}): EmbeddingBenchmarkReport {
  const now = input.now ?? (() => new Date());
  const rows = Object.fromEntries(
    ROW_IDS.map((id) => [id, { reason: "not_run", status: "unmeasured" }]),
  ) as Record<GateRowId, GateRow>;
  return {
    device: input.device,
    finishedAt: null,
    modelVersion: input.modelVersion,
    rows,
    schemaVersion: 1,
    startedAt: now().toISOString(),
  };
}

function resultFor(id: GateRowId, value: number | boolean): boolean | null {
  const gate = EMBEDDING_GATE[id];
  if (gate.comparison === null) return null;
  if (gate.comparison === "false") return value === false;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Gate ${id} requires a finite numeric value`);
  }
  return gate.comparison === "max"
    ? value <= gate.threshold
    : value >= gate.threshold;
}

export function recordMeasurement(
  report: EmbeddingBenchmarkReport,
  id: GateRowId,
  measurement: {
    evidence?: Record<string, boolean | number | string | null>;
    method: string;
    sampleCount: number;
    unit?: GateUnit;
    value: boolean | number;
  },
): void {
  if (
    !Number.isSafeInteger(measurement.sampleCount) ||
    measurement.sampleCount < 1
  ) {
    throw new Error(`Gate ${id} requires a positive measured sample count`);
  }
  if (measurement.method.trim().length === 0) {
    throw new Error(`Gate ${id} requires a measurement method`);
  }
  if (
    typeof measurement.value === "number" &&
    !Number.isFinite(measurement.value)
  ) {
    throw new Error(`Gate ${id} cannot record a non-finite value`);
  }
  const unit = measurement.unit ?? EMBEDDING_GATE[id].unit;
  report.rows[id] = {
    evidence: measurement.evidence ?? {},
    method: measurement.method,
    passes: resultFor(id, measurement.value),
    sampleCount: measurement.sampleCount,
    status: "measured",
    unit,
    value: measurement.value,
  };
}

export function recordUnmeasured(
  report: EmbeddingBenchmarkReport,
  id: GateRowId,
  reason: string,
): void {
  if (reason.trim().length === 0)
    throw new Error(`Gate ${id} requires an unmeasured reason`);
  report.rows[id] = { reason, status: "unmeasured" };
}

export function recordFailure(
  report: EmbeddingBenchmarkReport,
  id: GateRowId,
  reason: string,
): void {
  if (reason.trim().length === 0)
    throw new Error(`Gate ${id} requires a failure reason`);
  report.rows[id] = { reason, status: "failed" };
}

export function finishReport(
  report: EmbeddingBenchmarkReport,
  now: () => Date = () => new Date(),
): void {
  report.finishedAt = now().toISOString();
}

/** Nearest-rank p95. The raw samples remain in report evidence for auditability. */
export function percentile95(samples: readonly number[]): number {
  if (samples.length === 0) throw new Error("p95 requires at least one sample");
  if (samples.some((sample) => !Number.isFinite(sample) || sample < 0)) {
    throw new Error("p95 samples must be finite and non-negative");
  }
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] as number;
}

/** Wilson score lower bound for a binomial proportion at 95% confidence. */
export function wilsonLower95(successes: number, trials: number): number {
  if (
    !Number.isSafeInteger(successes) ||
    !Number.isSafeInteger(trials) ||
    trials < 1 ||
    successes < 0 ||
    successes > trials
  ) {
    throw new Error(
      "Wilson interval requires integer successes within non-zero trials",
    );
  }
  const z = 1.959963984540054;
  const proportion = successes / trials;
  const zSquared = z * z;
  const denominator = 1 + zSquared / trials;
  const center = proportion + zSquared / (2 * trials);
  const margin =
    z *
    Math.sqrt(
      (proportion * (1 - proportion) + zSquared / (4 * trials)) / trials,
    );
  return (center - margin) / denominator;
}

export function gateRowIds(): readonly GateRowId[] {
  return ROW_IDS;
}
