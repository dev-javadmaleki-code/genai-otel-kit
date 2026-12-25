# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- The email-redaction property test generated local parts that start with a
  non-word character (e.g. `.@a.example`) — the built-in rule anchors on
  `\b` and correctly leaves such non-emails alone, which made the property
  fail on unlucky seeds. The generator now starts local parts with a word
  character and draws surrounding context from characters outside the email
  grammar, so the property asserts exactly the guarantee the rule gives; a
  pinned unit case documents the boundary.

## [0.1.0] — 2026-12-23

Initial release.

### Added

- W3C/OpenTelemetry-compatible trace and span id generation and validation
  (`newTraceId`, `newSpanId`, `isValidTraceId`, `isValidSpanId`).
- Minimal OTel-shaped span model: attributes, events, status, injectable clock,
  idempotent `end`, exception recording, and sampler-driven `isRecording`
  no-op semantics (`Span`, `Tracer`, `startSpan` parent/child linking,
  `sharedTraceId`, `spanSnapshot`).
- Privacy-aware redaction with Luhn-validated card detection, email, phone,
  IPv4, bearer-token and API-key rules, `keysToSkip`, deep-walking
  non-mutating `apply`, and cycle-safe traversal (`Redactor`,
  `defaultRules`, `luhnCheck`).
- Exporters: `InMemoryExporter`, single-line JSON `ConsoleExporter`, buffered
  `JSONLFileExporter` with interval auto-flush and `pending` inspection, and
  the shared `SpanExporter` interface.
- `TracingPipeline`: redact-before-export span pipeline with
  fire-and-forget draining, `flush()`, and `shutdown()` cascading to exporter
  shutdown.
- GenAI helpers: `startLlmCallSpan` with `gen_ai.*` semantic attributes,
  `setLlmUsage`, pass-through `trackStream` (TTFT, chunk count, estimated
  tokens via the documented chars/4 heuristic) and `estimateTokens`.
- Illustrative-only cost estimation with operator-supplied price sheets
  (`CostTracker`, `CostTrackerError`, `DEFAULT_PRICING` placeholders).
- In-process metrics: nearest-rank percentile histograms, counters, a `Meter`
  registry, and `GenAIMetrics` aggregations (TTFT, latency, tokens).
- 160 offline tests (unit + integration + property-based) with enforced
  coverage thresholds; zero runtime dependencies; Node >= 20.
