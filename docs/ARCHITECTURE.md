# Architecture

## System overview

`genai-otel-kit` is a single-layer, dependency-free GenAI observability toolkit: a synchronous span model, privacy-aware redaction, exporters, LLM instrumentation helpers, token-cost estimation, and in-process metrics. No two layers, no parallel trees — eight modules, each owning one concern.

```mermaid
flowchart TB
    APP["application / middleware"] --> TRACER["Tracer (trace.ts)<br/>spans · ids · events · status"]
    TRACER --> LLMSPAN["startLlmCallSpan / trackStream (llm.ts)<br/>gen_ai.* semantic attributes · TTFT · chunk counts"]
    LLMSPAN --> PIPE["TracingPipeline (export.ts)<br/>snapshots finished spans"]
    PIPE --> REDACT["Redactor (redact.ts)<br/>runs BEFORE export"]
    REDACT --> EXP["SpanExporter:<br/>InMemory · Console · JSONLFile<br/>(wrapping a real OTel exporter is a 10-line adapter)"]
    EXP --> OUT["telemetry sink"]
    APP -.->|"usage from provider"| COST["CostTracker (cost.ts)<br/>operator price sheet, USD estimates"]
    APP -.-> METRICS["Meter / GenAIMetrics (metrics.ts)<br/>counters · nearest-rank percentile histograms"]
```

## The redaction-before-export rule

Redaction is not an optional post-step: the `TracingPipeline` snapshots every finished span and pushes its **attributes, event attributes and status message** through a `Redactor` before any exporter sees them. Only string _values_ transform — keys and non-string values pass through untouched — and inputs are never mutated (fresh structures always). Rules ship for emails, phone numbers, credit-card numbers (Luhn-validated, so `4111 1111 1111 1111` goes but a look-alike without a valid checksum stays), and API-key-shaped secrets; exact key names can be exempted.

## Module boundaries

```mermaid
flowchart LR
    index[index.ts public API] --> ids[ids: W3C trace/span ids<br/>from node:crypto]
    index --> trace[trace: Span · Tracer<br/>injectable clock · sampler]
    index --> redact[redact: Redactor · rules · luhnCheck]
    index --> export[export: pipeline · 3 exporters]
    index --> llm[llm: spans for LLM calls · streams · usage]
    index --> cost[cost: CostTracker · price sheets]
    index --> metrics[metrics: Counter · histogram · Meter · GenAIMetrics]
    llm --> trace
    export --> trace
    export --> redact
```

Rules: `trace.ts` depends on nothing but `ids.ts`; `llm.ts` composes over `trace.ts`; `export.ts` is the only module that touches `redact.ts` (enforcing the redaction-before-export rule); `cost.ts` and `metrics.ts` are standalone. Zero runtime dependencies; Node ≥ 20.

## What is deliberately NOT here

Context propagation, async instrumentation magic, OTLP wire formats and processors — the span model stays synchronous and unit-testable with an injectable clock. Attribute names follow the OpenTelemetry GenAI semantic conventions (`gen_ai.*`) so telemetry migrates to a full OTel SDK without renaming anything, and the exporter contract (`export(spans)` + optional `shutdown()`) is small enough that wrapping a real OTel `SpanExporter` is a ten-line adapter.
