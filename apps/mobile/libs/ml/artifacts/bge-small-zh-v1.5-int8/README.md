# Generated embedding bundle

`manifest.json` may say `buildStatus: "ready"` only after
`tools/embedding/export_quantize.py` has produced and verified real bytes. A
failed or rejected export does not replace the last ready bundle.

The exporter atomically replaces this manifest and adds these generated assets:

- `model.int8.ort`
- `vocab.txt`
- `tokenizer_config.json`
- `tokenizer-reference.json`
- `required_operators_and_types.config`
- `export-record.json`

The tokenizer config is the resolved, fixed contract even before an export. Do
not add placeholder model, vocabulary, parity, or reduced-ops files. A missing
artifact is an explicit rules-fallback state, not an invitation to make the app
or benchmark look ready.
