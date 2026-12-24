# Testing

## Test policy

- **Deterministic time.** The span model takes an injectable clock; stream helpers' TTFT capture is tested against controlled chunk timing. No test sleeps or depends on wall-clock resolution.
- **No network, no filesystem side effects beyond a temp file.** `JSONLFileExporter` tests write into `mkdtemp` directories and clean up; the console exporter captures output through injected writers.
- **Round-trips and snapshots.** Exporter output is re-parsed and compared; `spanSnapshot`/`toSpanRecord` shapes are asserted end-to-end so downstream tooling never sees a surprise field.
- **Redaction tested with adversarial look-alikes.** Non-Luhn digit runs must survive; keys must pass; only matching string values may change; the input object must not be mutated.

## Suite inventory (160 cases, 10 files)

| Area                 | Files     | What is covered                                                                                                                                                  |
| -------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identifiers          | `ids`     | W3C/OTel id shape and length, charset validity, uniqueness under generation, validator acceptance/rejection                                                      |
| Span model           | `trace`   | start/end lifecycle, parent links, attribute types, events, status, injectable-clock determinism, sampling hook, shared-trace-id mode                            |
| Redaction            | `redact`  | each default rule (email/phone/card/api-key), Luhn gating, key exemptions, nested object/array traversal, no-mutation guarantee, disabled mode                   |
| Pipeline + exporters | `export`  | redaction-before-export enforcement, in-memory/console/JSONL file exporters, shutdown semantics, span records                                                    |
| LLM helpers          | `llm`     | `gen_ai.*` attribute names per operation, TTFT on first chunk, chunk/char counting, early-break ends the span with unset status, `setLlmUsage`, `estimateTokens` |
| Cost                 | `cost`    | estimate arithmetic against the example sheet, `registerModel`, unknown-model error with known-model list, usage field mapping                                   |
| Metrics              | `metrics` | counters, nearest-rank percentiles, registry/meter, GenAI aggregations, snapshot shapes                                                                          |

## Invariants under test

1. **Redaction completeness**: every string attribute, event attribute and status message of every span exported through the pipeline has been through the redactor — asserted by exporting PII-bearing spans and checking the output.
2. **No mutation**: the original span/attribute structures are deep-compared before and after redaction.
3. **Id validity**: every generated trace/span id satisfies its validator.
4. **Determinism**: same injected clock sequence → identical span timing fields.

## Coverage gates

CI enforces 85/80/85/85. Current: 99.2 / 95.6 / 98.9 / 99.7 across the suite (measured 2026-12-24).
