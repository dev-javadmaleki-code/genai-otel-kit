# Engineering decisions

Numbered log of significant design decisions.

## D1 — Synchronous span model with an injectable clock

**Decision.** Spans are plain synchronous objects; time comes from an injectable `clock` (default `Date.now`); sampling is a hook called once per `startSpan`.

**Why.** Context propagation and async magic are where span libraries get complex and hard to test. A synchronous model with an injected clock is deterministic under test and covers everything a single-process GenAI service needs.

## D2 — Redaction before export, structurally enforced

**Decision.** The `TracingPipeline` — the only path to exporters — runs every finished span's attributes, event attributes and status message through a `Redactor` before export. Only string values transform; keys and non-string values pass through; inputs are never mutated.

**Why.** If redaction were an opt-in post-processing step, the one span you forget would be the one with the API key in its status message. Making the pipeline the enforcement point turns a policy into a structure.

## D3 — Luhn-validated card redaction

**Decision.** The card rule redacts only digit sequences that pass the Luhn checksum, not every 13–19 digit run.

**Why.** A blanket digit rule eats order numbers, invoice ids and timestamps; Luhn keeps those readable while catching real card numbers. `luhnCheck` is exported for reuse in custom rules.

## D4 — Placeholder price sheets, never real vendor prices

**Decision.** `DEFAULT_PRICING` ships only illustrative entries (`example-standard`, `example-premium`, `example-mini`) with round numbers. Real deployments pass their own sheet to the `CostTracker` constructor or `registerModel`.

**Why.** Provider pricing changes faster than libraries, and a stale hardcoded price silently corrupts cost dashboards. Estimating against a placeholder table errors loudly for unknown models (with the known list attached) instead of guessing.

## D5 — `gen_ai.*` semantic conventions, no OTel SDK dependency

**Decision.** LLM helpers write OpenTelemetry GenAI convention attribute names (`gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.time_to_first_token_ms`, usage fields) without depending on the OTel SDK.

**Why.** Telemetry from this kit correlates with (and later migrates to) a full OTel setup without renaming; meanwhile the package stays dependency-free and its spans remain plain objects.

## D6 — Tiny exporter contract

**Decision.** Exporters implement `export(spans)` plus an optional `shutdown()`. Built-ins: `InMemoryExporter` (tests), `ConsoleExporter` (development), `JSONLFileExporter` (zero-infra collection).

**Why.** A two-method contract makes wrapping a real OTel `SpanExporter` (OTLP/HTTP, OTLP/gRPC, Zipkin) a ten-line adapter, so the kit is a ramp into full observability rather than a dead end.

## D7 — Nearest-rank percentile histograms

**Decision.** The in-process metrics module computes nearest-rank percentiles over stored observations (counters, `Meter` registry, `GenAIMetrics` aggregations) — pull-based and synchronous.

**Why.** For a single Node process, exact nearest-rank percentiles over the actual observation set are cheap, deterministic and honest (no bucketing artifacts); when you outgrow one process, snapshot shapes map trivially to Prometheus/OpenMetrics exposition.

## D8 — W3C-compatible ids from `node:crypto`

**Decision.** Trace ids are 16 random bytes (32 hex), span ids 8 bytes (16 hex), both from `randomBytes`, with validators.

**Why.** Compatibility with the W3C `traceparent` format and OTel id constraints without any runtime dependency; randomness comes from the platform CSPRNG, not a hand-rolled PRNG (observability ids must not be predictable in aggregate dashboards).
