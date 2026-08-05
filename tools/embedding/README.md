# Embedding artifact and device gate

This Python tooling is intentionally outside the Bun workspaces. The standard
pipeline exports the exact pinned `BAAI/bge-small-zh-v1.5` revision, dynamically
quantizes `Gather` and constant-weight `MatMul` parameters to INT8, converts the
result to ORT format, and generates a type-reduced operator config for an ARM
ONNX Runtime build.

It refuses to publish when either host-checkable gate fails:

- model + tokenizer installed bytes exceed 35 MiB;
- there are fewer than 200 balanced golden pairs or 60 labelled same-domain hard
  negatives, or the full corpus's pairwise agreement has a two-sided 95% Wilson
  lower bound below 75%.

## Export from the pinned source

```bash
cd /Users/kidney/Workspace/Fun/rend/tools/embedding
python3.11 -m venv .venv
.venv/bin/python -m pip install --requirement requirements.lock
.venv/bin/python export_quantize.py
```

For an offline machine, first place the exact snapshot for revision
`7999e1d3359715c523056ef9478215996d62a620` on disk, then run:

```bash
.venv/bin/python export_quantize.py --source-dir /absolute/path/to/snapshot
```

`--reuse-quantized-onnx` is a deliberately labelled recovery path for a
checksum-verified ONNX export whose source snapshot is temporarily unavailable.
It does not claim to export the weights again; it records the input ONNX SHA,
regenerates every HF tokenizer fixture, converts to ORT, creates the reduced-ops
config, and reruns both host gates:

```bash
.venv/bin/python export_quantize.py \
  --reuse-quantized-onnx /absolute/path/to/model.int8.onnx \
  --reuse-vocabulary /absolute/path/to/vocab.txt
```

When only checked-in fixtures change, re-run their tokenizer and golden gates
against the current checksum-verified ORT bytes without claiming to re-export
the model. The new record links to the previous export record by SHA-256:

```bash
.venv/bin/python export_quantize.py --regate-published
```

A successful run publishes these files under
`apps/mobile/libs/ml/artifacts/bge-small-zh-v1.5-int8/`:

- `model.int8.ort`;
- `vocab.txt` and the resolved `tokenizer_config.json`;
- `tokenizer-reference.json`, containing literal Python/HF IDs;
- `required_operators_and_types.config` for a reduced ARM runtime;
- `manifest.json` and `export-record.json`, containing exact versions,
  quantization settings, byte sizes, checksums, and observed golden results.

Publishing starts only after both host gates pass. Each file is replaced
atomically and `manifest.json` is written last, so an interruption cannot make a
mixed bundle pass checksum verification; rerun the exporter if publication is
interrupted. `run-record.json` is an ignored local log of the most recent
attempt; the checked-in successful record is `export-record.json`.

## Build the benchmark app

Use a Release build. The adapter rejects `http://` and `https://` asset URIs, so
a Debug build that serves the model from Metro fails as `artifact_missing`
instead of quietly downloading model bytes at runtime.

```bash
bun run --cwd apps/mobile ios --configuration Release --device "<iPhone name or UDID>"
bun run --cwd apps/mobile android --variant release --device "<adb serial>"
```

Run at least an iPhone 11 and a Pixel 6a, or replace either with the slowest
actually-supported device. The native probe refuses simulators and emulators.
Launch the protected benchmark route with exactly:

```bash
tools/embedding/device_benchmark.sh launch ios "<iPhone name or UDID>"
tools/embedding/device_benchmark.sh launch android "<adb serial>"
```

Tap the run button and keep scrolling while inference runs. The harness records
only actual timings and native process RSS samples. After it finishes, select
whether a visible hitch was actually observed; until then that row remains
unmeasured. Leaving the foreground or locking the phone invalidates the timing
run instead of retaining partial numbers.

Collect the device report without overwriting an existing local file:

```bash
tools/embedding/device_benchmark.sh collect ios "<iPhone name or UDID>" /absolute/path/iphone-11-device-report.json
tools/embedding/device_benchmark.sh collect android "<adb serial>" /absolute/path/pixel-6a-device-report.json
```

The device report covers installed artifact bytes, fresh ORT session creation
p95, single-post p95 over all positive and negative golden documents, an exact
420-character worst case, true chunked batches of 60, peak additional native
RSS, the checked-in 260-pair/60-hard-negative Wilson result, and the
owner-observed JS/UI row. Compressed app
download and power remain explicitly unmeasured because the app cannot infer
those values from its own process.

## Compressed download and power evidence

For compressed incremental download, produce matched Release `.ipa`, `.apk`, or
`.aab` archives from the same source/profile: one baseline without the runtime
and artifact, and one candidate with them. The finalizer measures the actual
archive-byte delta and hashes both inputs.

For power, capture a real one-hour idle baseline with the platform energy tool.
Then start the screen's one-hour power workload while capturing a second trace.
Do not extrapolate a shorter sample. An early stop is recorded as `aborted`, and
backgrounding or locking the app records `failed`; the finalizer rejects both.
Collect the app's workload evidence:

```bash
tools/embedding/device_benchmark.sh collect-power ios "<iPhone name or UDID>" /absolute/path/iphone-power-workload.json
tools/embedding/device_benchmark.sh collect-power android "<adb serial>" /absolute/path/pixel-power-workload.json
```

Merge and validate the external measurements with no defaults:

```bash
tools/embedding/.venv/bin/python tools/embedding/finalize_benchmark.py \
  --device-report /absolute/path/device-report.json \
  --baseline-app /absolute/path/baseline.ipa \
  --candidate-app /absolute/path/candidate.ipa \
  --power-increment-percent-per-hour '<measured difference>' \
  --power-baseline-evidence /absolute/path/idle-energy-export \
  --power-inference-evidence /absolute/path/inference-energy-export \
  --power-workload-evidence /absolute/path/power-workload.json \
  --power-method '<tool and exact subtraction method>' \
  --output /absolute/path/final-device-report.json
```

Use `.apk`/`.aab` paths for Android. The finalizer exits 2 and lists every
unmeasured row if evidence is incomplete; it exits 1 if a measured hard gate
fails. No value is estimated, inferred from a device class, or filled with a
plausible default.
