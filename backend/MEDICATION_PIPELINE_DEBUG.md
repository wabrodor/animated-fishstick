# Medication pipeline diagnostic logging

Set `MEDICATION_PIPELINE_DEBUG=true` in the backend environment and restart the API to enable stage logs. Set it to `false` to disable them. Logging is implemented centrally in `medicine/diagnostics.ts` so it can be kept in the codebase and switched off without removing the instrumentation.

The instrumentation is metadata-only. It intentionally does not log patient identifiers, medicine names, raw OCR text, images, full database documents, clinical notes, credentials or API keys.

Stages:
- `ocr`: image read and OCR completion metadata.
- `ocr-structuring`: AI extraction start and candidate-count outcome.
- `catalogue`: MongoDB query count and ranked candidate outcome.
- `compound`: ingredient-signature completeness/count during confirmed product comparison.
- `reconciliation`: source-record lookups, active medication record count, ambiguous catalogue links and saved discrepancy count.
- `fda`: request metadata, HTTP status and evidence status (cached requests may not produce a network log).
- `assessment`: deterministic screening, AI narrative generation and final result readiness.
