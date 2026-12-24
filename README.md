# genai-otel-kit

**GenAI observability toolkit for Node.js: OpenTelemetry spans, TTFT metrics, cost tracking and privacy-aware instrumentation.**

[![CI](https://github.com/dev-javadmaleki-code/genai-otel-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/dev-javadmaleki-code/genai-otel-kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

`genai-otel-kit` gives GenAI applications the three telemetry signals they are
most often missing — **time-to-first-token, cost per call, and traces that
don't leak user data** — in a zero-runtime-dependency TypeScript package that
runs on plain Node.js. It implements the load-bearing subset of the
OpenTelemetry tracing model (traces, spans, events, status, sampling) plus
GenAI-specific helpers (`gen_ai.*` attributes, stream tracking, token-based
cost estimation) and a redaction layer that runs **before** anything leaves
the process.

> Part of the [ai-engineering-portfolio](https://github.com/dev-javadmaleki-code/ai-engineering-portfolio) collection.

- **Zero runtime dependencies** — pure TypeScript on native Node.js APIs
  (`node:crypto`, `node:fs/promises`).
- **OTel-shaped, not OTel-locked** — W3C trace/span ids, OTel status and
  attribute semantics, and a 10-line bridge to a real OTLP exporter when you
  need one.
- **TTFT and streaming metrics** — wrap any async iterable with
  `trackStream` and get time-to-first-token, chunk counts, and estimated
  tokens without touching your provider code.
- **Cost tracking from your price sheet** — token counts in, USD out; the
  shipped defaults are clearly fake placeholders, so nothing silently lies.
- **Privacy-aware by construction** — a `TracingPipeline` snapshots finished
  spans through a deep-walking `Redactor` (emails, phones, IPv4, bearer
  tokens, key-shaped secrets, Luhn-valid cards) before any exporter sees
  them.
- **Testable to the clock** — injectable clocks, injectable sinks, and
  deterministic unit tests (no sleeps, no flakiness).

## Table of contents

1. [The engineering problem](#the-engineering-problem)
2. [Features at a glance](#features-at-a-glance)
3. [Installation](#installation)
4. [Quick start](#quick-start)
5. [Spans & the OTel-compatible subset](#spans--the-otel-compatible-subset)
6. [GenAI semantic attributes](#genai-semantic-attributes)
7. [TTFT & streaming metrics](#ttft--streaming-metrics)
8. [Cost tracking](#cost-tracking)
9. [Privacy-aware instrumentation](#privacy-aware-instrumentation)
10. [In-process metrics](#in-process-metrics)
11. [API reference](#api-reference)
12. [Architecture](#architecture)
13. [Design decisions](#design-decisions)
14. [Testing strategy](#testing-strategy)
15. [Roadmap](#roadmap)
16. [License](#license)

## The engineering problem

Most GenAI applications ship as black boxes. The failure modes are boringly
consistent:

- **Latency is invisible where it matters.** Users don't experience a chat
  completion's total latency; they experience _time to first token_ (TTFT) —
  the pause before the first word appears. Standard APM tools record request
  start/end and cannot tell a 400 ms TTFT + 9.6 s tail stream from a 10 s
  wall of silence before a single dump.
- **Cost is unauditable.** Token counters live in provider response objects
  that get discarded in application code. Six weeks later nobody can say why
  the inference bill doubled, which feature did it, or which model was worth
  its premium price.
- **Token spend is unaggregated.** Even when usage fields are read, they
  land in logs — unstructured, unqueryable, and per-request only.
- **Telemetry leaks PII.** The instinct is to dump prompts, user emails, and
  error messages into span attributes — which now replicate into every
  tracing backend, log store, and third-party SaaS you ship telemetry to.
  Once redaction happens "later, in the pipeline", it already happened too
  late.

Solving this with the full OpenTelemetry SDK is a legitimate answer — and
the wrong default for many services. The OTel SDK brings a dependency tree,
async context propagation subtleties, and exporters that solve problems a
single-process GenAI service doesn't have. `genai-otel-kit` implements the
subset that actually carries the signal: one tracer, parent/child spans,
scalar attributes with `gen_ai.*` names, deterministic sampling, TTFT on any
stream, token-to-cost math, and redaction that structurally runs before
export.

## Features at a glance

| Need                            | Where                                                             |
| ------------------------------- | ----------------------------------------------------------------- |
| W3C trace/span id generation    | `newTraceId`, `newSpanId`, `isValidTraceId`, `isValidSpanId`      |
| Spans with attributes & events  | `Tracer#startSpan`, `Span#set/addEvent/setStatus/recordException` |
| Idempotent end + frozen content | `Span#end` (second call returns `0`, post-end writes are no-ops)  |
| Sampling head room              | `Tracer` option `sampler: (name) => boolean` → `isRecording`      |
| Deterministic tests             | `Tracer` option `clock: () => number`                             |
| LLM call spans                  | `startLlmCallSpan`, `setLlmUsage`                                 |
| Streaming metrics (TTFT, …)     | `trackStream`, `estimateTokens`                                   |
| Cost estimation                 | `CostTracker`, `registerModel`, `DEFAULT_PRICING` (illustrative!) |
| Redaction before export         | `Redactor`, `defaultRules`, `luhnCheck`, `TracingPipeline`        |
| Exporters                       | `InMemoryExporter`, `ConsoleExporter`, `JSONLFileExporter`        |
| In-process metrics              | `Histogram`, `Counter`, `Meter`, `GenAIMetrics`                   |

## Installation

```bash
npm install genai-otel-kit
```

Requirements: Node.js >= 20. ESM only (the package ships
`"type": "module"` with a single `.` entry point; `dist/index.d.ts` is
generated by `tsup`).

## Quick start

A complete, runnable program: a tracer, a pipeline with console export and
redaction, and one streaming chat call whose attributes contain a user
email. Save as `demo.mjs` and run with `node demo.mjs`.

```js
import {
  ConsoleExporter,
  Redactor,
  Tracer,
  TracingPipeline,
  startLlmCallSpan,
  trackStream,
} from 'genai-otel-kit'

const tracer = new Tracer()
const pipeline = new TracingPipeline({
  tracer,
  exporter: new ConsoleExporter(),
  redactor: new Redactor(), // runs before anything is printed
})

const span = startLlmCallSpan(tracer, {
  model: 'example-standard',
  operation: 'chat',
  attributes: {
    'gen_ai.request.max_tokens': 256,
    'app.user.contact': 'user@example.com', // will arrive as [email]
  },
})

async function* fakeStream() {
  await new Promise((resolve) => setTimeout(resolve, 25)) // provider latency
  yield 'The answer '
  yield 'is 42.'
}

for await (const chunk of trackStream(span, fakeStream())) {
  process.stdout.write(chunk)
}
// trackStream has now ended the span with:
//   gen_ai.time_to_first_token_ms, gen_ai.stream.chunks,
//   gen_ai.response.estimated_tokens, status = ok

await pipeline.shutdown()
```

Console output (one compact JSON line per span):

<!-- prettier-ignore -->
```json
{"traceId":"5b1f0c2a…","spanId":"e9e51072f5db58e5","name":"chat example-standard","status":"ok","attributes":{"gen_ai.request.max_tokens":256,"app.user.contact":"[email]","gen_ai.operation.name":"chat","gen_ai.request.model":"example-standard","gen_ai.time_to_first_token_ms":25,"gen_ai.stream.chunks":2,"gen_ai.response.estimated_tokens":5},"events":[{"name":"gen_ai.stream.first_chunk","at":1771900000026},{"name":"gen_ai.stream.completed","at":1771900000029}],"durationMs":27}
```

For a non-streaming call you control the span lifecycle yourself — record
the provider's real usage, then end:

```js
import { setLlmUsage, startLlmCallSpan } from 'genai-otel-kit'

const span = startLlmCallSpan(tracer, {
  model: 'example-standard',
  operation: 'chat',
  attributes: { 'gen_ai.request.max_tokens': 256 },
})
const { text, usage } = await callProvider() // your code
setLlmUsage(span, { ...usage, finishReason: 'stop' })
span.setStatus('ok', 'done')
span.end()
```

## Spans & the OTel-compatible subset

**What's implemented** (mirroring the OTel tracing data model):

- W3C Trace Context identifiers: 32-hex trace ids, 16-hex span ids, all-zero
  rejected as invalid.
- One tracer per instrumentation; spans created with
  `tracer.startSpan(name, { attributes, parent, root })`. Child spans share
  the parent's trace id and get a fresh span id; `root: true` forces a new
  trace.
- Scalar attributes only (`string | number | boolean`) — the same constraint
  OTel applies, which keeps serialization boring.
- Timestamped events, `status` (`unset | ok | error`) with a status message,
  and `recordException(err)` capturing `exception.type` +
  `exception.message`.
- Head sampling: `sampler: (spanName) => boolean`. Rejected spans return
  with `isRecording === false`: the same object flows through your code, all
  mutations become no-ops, and exporters skip them — zero `if (sampled)`
  branches in application code.
- `onFinish` hooks on the tracer (the mechanism `TracingPipeline` uses), and
  injectable `clock` for deterministic duration tests.

**What's deliberately NOT implemented:** async context propagation
(`AsyncLocalStorage` magic), batch processors with retry, OTLP wire encoding,
remote span context ingestion, and cross-service baggage. Those belong to a
full SDK.

**Bridging to a real OTel SDK** is a design note, not a dependency: every
finished span is convertible through `toSpanRecord(span)` (or
`spanSnapshot(span, yourTransform)`) into a plain object whose keys are
OTLP-compatible. An adapter is roughly:

```js
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base'

const bridge = {
  async export(spans) {
    for (const record of spans.map(toSpanRecord)) {
      // map record → your SDK's SpanData and forward to its exporter
    }
  },
}
```

Use `TracingPipeline` with this bridge exporter exactly like the built-ins;
redaction still runs first.

## GenAI semantic attributes

Attribute names follow the OpenTelemetry GenAI semantic conventions
(`gen_ai.*`) so telemetry stays correlatable across tools. The kit sets and
reads:

| Attribute                          | Set by                   | Meaning                                        |
| ---------------------------------- | ------------------------ | ---------------------------------------------- |
| `gen_ai.operation.name`            | `startLlmCallSpan`       | `chat`, `completion`, `embedding`, `tool_call` |
| `gen_ai.request.model`             | `startLlmCallSpan`       | Model identifier                               |
| `gen_ai.request.max_tokens`        | caller, via `attributes` | Requested generation cap                       |
| `gen_ai.request.temperature`       | caller, via `attributes` | Sampling temperature                           |
| `gen_ai.usage.input_tokens`        | `setLlmUsage`            | Provider-reported prompt tokens                |
| `gen_ai.usage.output_tokens`       | `setLlmUsage`            | Provider-reported completion tokens            |
| `gen_ai.response.finish_reason`    | `setLlmUsage`            | `stop`, `length`, `tool_calls`, …              |
| `gen_ai.time_to_first_token_ms`    | `trackStream`            | Wall-clock ms to the first yielded chunk       |
| `gen_ai.stream.chunks`             | `trackStream`            | Number of chunks yielded                       |
| `gen_ai.response.estimated_tokens` | `trackStream`            | `ceil(totalChars / 4)` heuristic               |

Span names follow the convention `{operation} {model}` — e.g.
`chat example-standard`. Custom attributes (`app.*`) are encouraged; they
flow through redaction like everything else.

## TTFT & streaming metrics

`trackStream(span, source)` wraps any `AsyncIterable<string | { text? }>`
and yields every chunk through untouched, while measuring:

- **TTFT** — `gen_ai.time_to_first_token_ms`, measured with `Date.now()` at
  the first yielded chunk minus generator start. This is the number users
  feel; record it into `GenAIMetrics.recordTTFT` to get p50/p95/p99.
- **Chunk count** — `gen_ai.stream.chunks`. Sudden drops in chunk counts
  with stable token counts are a classic silent-degradation signal.
- **Estimated tokens** — `gen_ai.response.estimated_tokens`, using the
  documented `ceil(chars / 4)` heuristic (`estimateTokens`).

Failure and cancellation semantics are explicit:

- the source throws → `recordException` + `end` + the error is rethrown to
  the consumer;
- the consumer `break`s out of the loop → the span is ended with status
  `unset` (an aborted stream is neither success nor failure);
- normal completion → status `ok` + `end`.

## Cost tracking

```js
import { CostTracker } from 'genai-otel-kit'

const costs = new CostTracker() // starts with ILLUSTRATIVE placeholders only
costs.registerModel('gpt-thing', { inputPer1M: 2.5, outputPer1M: 10 }) // your real prices

const estimate = costs.estimate('gpt-thing', { inputTokens: 12_400, outputTokens: 2_100 })
// → { model, inputTokens, outputTokens,
//     inputCost: 0.031, outputCost: 0.021, totalCost: 0.052, currency: 'USD' }
```

> **⚠ The entries in `DEFAULT_PRICING` (`example-standard`,
> `example-premium`, `example-mini`) are illustrative round-number
> placeholders, not vendor prices.** They exist so examples and tests have
> obvious arithmetic. Real rates change per vendor, per tier, and per
> contract — supply your own price sheet via the constructor or
> `registerModel`, and keep it in sync. Unknown models throw
> `CostTrackerError` listing the models that _are_ registered, rather than
> silently estimating with the wrong price.

Costs are linear in tokens (`tokens / 1_000_000 × price`) — the same model
providers bill by. Multiply by your call volume for budgeting; combine with
`gen_ai.usage.*` attributes on spans to attribute spend per feature.

## Privacy-aware instrumentation

Redaction runs **before export**. A `TracingPipeline` snapshots each
finished span (attributes, event attributes, and the status message) through
`Redactor#apply`, which deep-walks objects and arrays, transforms **only
string values**, never mutates the input, and handles cycles. Exporters
receive redacted snapshots; the in-process originals keep their data —
nothing to un-redact later, and nothing un-redacted ever leaves the process.

Default rules (ordered most specific first — order matters, because a
Luhn-valid card is digit-shaped enough to tempt looser rules):

| #   | Rule name        | Matches                                                           | Replaced with |
| --- | ---------------- | ----------------------------------------------------------------- | ------------- |
| 1   | `bearer-token`   | `Bearer …` tokens (8+ chars, case-insensitive)                    | `[token]`     |
| 2   | `api-key-secret` | `sk-…`, `xoxb-…`, `ghp_…`, `api_key=…` shapes (16+ chars)         | `[secret]`    |
| 3   | `credit-card`    | 13–19 digit sequences **passing the Luhn checksum**               | `[card]`      |
| 4   | `email`          | RFC-ish email addresses                                           | `[email]`     |
| 5   | `ipv4`           | Dotted quads with valid octets (0–255)                            | `[ip]`        |
| 6   | `phone`          | E.164 and common separated formats (9–15 digits, not date-shaped) | `[phone]`     |

Notes that matter:

- **Cards require Luhn.** `4111111111111111` (the classic test number) is
  redacted; `4111111111111112` is not — one digit off, checksum fails. The
  `luhnCheck` helper is exported.
- **Phones are conservative.** Unseparated 10-digit identifiers are left
  alone (they collide with order ids), and date-shaped strings like
  `2023-12-31` are protected by an explicit guard. Rule patterns and guards
  are data (`RedactionRule`), not code — add your own for patient ids,
  account numbers, or internal codenames.
- **`keysToSkip`** exempts exact keys (`['traceId', 'spanId']` is the
  canonical example) so identifiers you control pass through untouched while
  everything else gets scrubbed.
- `enabled: false` turns the redactor into a pass-through — useful for
  debugging a single test run, dangerous in production.

## In-process metrics

`GenAIMetrics` records the three GenAI aggregates — TTFT, end-to-end
latency, and token counts — into a `Meter` (its own unless you share one):

```js
import { GenAIMetrics } from 'genai-otel-kit'

const metrics = new GenAIMetrics()
metrics.recordTTFT(182) // from span.attributes['gen_ai.time_to_first_token_ms']
metrics.recordLatency(9_640) // from span.durationMs
metrics.recordTokens(1_240, 310) // from gen_ai.usage.*

const { ttft, tokensIn } = metrics.snapshot()
ttft.p95 // nearest-rank 95th percentile of recorded TTFTs
```

`Histogram` uses the **nearest-rank** method on a sorted copy: the p95 of
`[10, 20, 30, 40, 50]` is `50` (`ceil(0.95 × 5) = 5`th value), of `1..10` is
`10`. Empty histograms return all-zero snapshots instead of `NaN` — safe to
serialize and graph before the first request arrives. Snapshots are plain
objects: forward them to Prometheus/OpenMetrics exposition or your OTel SDK
when you outgrow one process.

## API reference

All exports come from the package root (`genai-otel-kit`).

### ids

| Export               | Signature / notes      |
| -------------------- | ---------------------- |
| `newTraceId()`       | 32 lowercase hex chars |
| `newSpanId()`        | 16 lowercase hex chars |
| `isValidTraceId(id)` | 32 hex, not all zeros  |
| `isValidSpanId(id)`  | 16 hex, not all zeros  |

### trace

| Export                                | Notes                                                                                                                                               |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new Tracer(opts?)`                   | `opts: { clock?, sampler?, sharedTraceId? }`                                                                                                        |
| `tracer.startSpan(name, opts?)`       | `opts: { attributes?, parent?, root? }`                                                                                                             |
| `tracer.onFinish(hook)`               | returns unregister fn; hook errors are swallowed                                                                                                    |
| `Span`                                | `traceId`, `spanId`, `parentId?`, `name`, `isRecording`, `attributes`, `status`, `statusMessage?`, `events`, `startedAt`, `endedAt?`, `durationMs?` |
| `span.set / setAttributes / addEvent` | no-ops when not recording or ended                                                                                                                  |
| `span.setStatus(status, message?)`    | `SpanStatus = 'unset' \| 'ok' \| 'error'`                                                                                                           |
| `span.recordException(err)`           | `exception` event + `error` status; accepts `unknown`                                                                                               |
| `span.end(attrs?)`                    | returns duration ms; idempotent, second call returns `0`                                                                                            |
| `spanSnapshot(span, transform?)`      | ended copy with optional value transform (redaction hook)                                                                                           |
| `type SpanEvent`                      | `{ name, at, attributes? }`                                                                                                                         |

### redact

| Export                          | Notes                                     |
| ------------------------------- | ----------------------------------------- |
| `new Redactor(opts?)`           | `opts: { rules?, enabled?, keysToSkip? }` |
| `redactor.apply(value)`         | deep-walking, non-mutating, cycle-safe    |
| `redactor.applyToString(value)` | rule pipeline on a single string          |
| `defaultRules()`                | six rules, most specific first            |
| `luhnCheck(digits)`             | Luhn checksum, separators ignored         |
| `type RedactionRule`            | `{ name, pattern, replacement, guard? }`  |

### export

| Export                               | Notes                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `interface SpanExporter`             | `export(spans)`, optional `shutdown()`                                     |
| `new InMemoryExporter()`             | `.spans`, `.reset()`                                                       |
| `new ConsoleExporter(opts?)`         | one JSON line per span; `opts.log` injectable                              |
| `new JSONLFileExporter(path, opts?)` | `opts.flushIntervalMs` (0 = manual); `.pending`, `.flush()`, `.shutdown()` |
| `new TracingPipeline(opts)`          | `{ tracer, exporter, redactor? }`; `.flush()`, `.shutdown()`               |
| `toSpanRecord(span)`                 | OTLP-ish plain object                                                      |

### llm

| Export                           | Notes                                                  |
| -------------------------------- | ------------------------------------------------------ |
| `startLlmCallSpan(tracer, opts)` | `{ model, operation, attributes?, parent? }`           |
| `setLlmUsage(span, usage)`       | `{ inputTokens, outputTokens, finishReason? }`         |
| `trackStream(span, source)`      | async generator; pass-through + TTFT + counts          |
| `estimateTokens(text)`           | `ceil(chars / 4)`                                      |
| `type LlmOperation`              | `'chat' \| 'completion' \| 'embedding' \| 'tool_call'` |

### cost

| Export                            | Notes                                         |
| --------------------------------- | --------------------------------------------- |
| `new CostTracker(pricing?)`       | defaults to `DEFAULT_PRICING` (illustrative!) |
| `tracker.registerModel(model, p)` | add/replace pricing; chainable                |
| `tracker.estimate(model, usage)`  | throws `CostTrackerError` for unknown models  |
| `DEFAULT_PRICING`                 | placeholder sheet — override with real prices |

### metrics

| Export                           | Notes                                            |
| -------------------------------- | ------------------------------------------------ |
| `new Histogram()` / `observe(v)` | nearest-rank p50/p95/p99 snapshots               |
| `new Counter()` / `inc(by?)`     | monotonic counter                                |
| `new Meter()`                    | `histogram(name)`, `counter(name)`, `snapshot()` |
| `new GenAIMetrics(meter?)`       | `recordTTFT`, `recordLatency`, `recordTokens`    |
| `GENAI_METRIC_NAMES`             | instrument names used by `GenAIMetrics`          |

## Architecture

```mermaid
flowchart TB
    APP["application code"] -->|"startLlmCallSpan / tracer.startSpan"| TRACER["Tracer<br/>ids · clock · sampler · sharedTraceId"]
    STREAM["provider stream (any async iterable)"] -->|trackStream| TRACER
    TRACER --> SPAN["Span<br/>attributes · events · status"]
    SPAN -->|"end() → onFinish hooks (once)"| PIPE["TracingPipeline"]
    PIPE -->|"snapshot → Redactor (BEFORE export)"| REDACT["Redactor<br/>email · phone · Luhn card · api-key"]
    REDACT --> EXPORTERS["InMemory · Console · JSONLFile<br/>or a 10-line OTel exporter adapter"]
    EXPORTERS --> SINK["telemetry sink"]
```

The same flow as an ASCII sketch:

```text
                 application code
                        │  startLlmCallSpan / tracer.startSpan
                        ▼
   ┌──────────────┐   ┌──────────────────────────────────────────────┐
   │  Provider    │   │  Tracer                                       │
   │  stream ─────┼──▶│  ids · clock · sampler · sharedTraceId        │
   │  (any async  │   │        │ startSpan                             │
   │  iterable)   │   │        ▼                                       │
   └──────────────┘   │  Span ── attributes ── events ── status       │
                      │    │      (mutations no-op unless recording)  │
                      │    │ end() ──▶ onFinish hooks ── once         │
                      └────┼──────────────────────────────────────────┘
                           │
                           ▼  trackStream measures TTFT · chunks · est. tokens
                  ┌─────────────────────┐
                  │  TracingPipeline    │  queue → async drain
                  │        │            │
                  │        ▼            │
                  │  spanSnapshot ─────┼──▶ Redactor.apply (deep walk,
                  │  (ended copy)      │      keysToSkip, rules 1–6)
                  └────────┬───────────┘
                           ▼
        ┌──────────────────┴───────────────────┐
        ▼                ▼                     ▼
  ConsoleExporter   JSONLFileExporter    your OTLP bridge
  (1 JSON line)     (buffer + append)    (toSpanRecord → SDK)
        or InMemoryExporter (tests)
                           │
                           ▼
        GenAIMetrics ── TTFT / latency / token histograms ──▶ dashboards
        CostTracker ── gen_ai.usage.* ──▶ USD per call
```

## Design decisions

1. **Zero runtime dependencies.** The whole point is a small, auditable
   observability layer; a dependency tree that out-weighs the app it
   instruments is self-defeating. Everything uses `node:crypto`,
   `node:fs/promises`, and standard JS.
2. **Synchronous, mutable spans.** No promise-returning `setAttribute`, no
   context propagation. Instrumentation must be free at the call site; async
   ergonomics live only where the domain is async (`trackStream`).
3. **Redaction is a pipeline stage, not a convention.** The exporter
   contract has no "please redact" flag — the pipeline snapshots and
   redacts, so a misconfigured exporter still cannot emit raw user content.
4. **Snapshots, not live spans, are exported.** Spans are frozen on `end`;
   the pipeline exports an immutable copy. A late mutation can never rewrite
   telemetry that already shipped.
5. **Sampling as no-op objects.** Non-recording spans keep the same API —
   application code stays branch-free; the instrumentation layer absorbs the
   conditional.
6. **Estimated tokens are labeled estimates.** `ceil(chars/4)` is documented
   as a heuristic and recorded under `estimated_tokens`, never confused with
   provider-reported `gen_ai.usage.*`.
7. **Cost math is linear and boring.** No amortization, no cache-hit
   pricing, no per-batch deductions — providers bill linearly per token, so
   the estimator does too. Real pricing is the operator's data, and the
   defaults are unmistakably fake.
8. **Nearest-rank percentiles.** Interpolated percentiles on tiny samples
   fabricate precision; nearest-rank reports a value you actually observed.
9. **Files over sockets.** `JSONLFileExporter` appends to a local file —
   zero infrastructure, replayable, greppable. Network exporters are a
   bridge away, not a built-in.

## Testing strategy

- **160 offline tests** across unit (`tests/unit/`) and integration
  (`tests/integration/`), all deterministic:
  - `ids`: format, uniqueness over 1000 draws, W3C all-zero rejection, plus
    a property test over generated hex strings.
  - `trace`: parent/child linking, `sharedTraceId` modes, injectable-clock
    durations, idempotent `end`, frozen-after-end writes, sampler no-ops,
    hook registration/unregistration, snapshot transforms.
  - `redact`: every default rule with positive **and** negative examples
    (fake data only — `4111111111111111`, `user@example.com`), Luhn
    boundary cases, nested/array/cyclic walking, `keysToSkip`, non-mutation,
    custom rules and guards, idempotence properties.
  - `export`: console output via `vi.spyOn(console, 'log')`, JSONL writes to
    `fs.mkdtemp` scratch directories, flush/shutdown/pending semantics,
    auto-flush timer behavior, non-recording skips.
  - `llm`: chunk pass-through identity, TTFT ≥ 0 with real sub-5 ms delays,
    hand-computed token estimates, error rethrow with exception events,
    consumer-break ending.
  - `cost`: hand-computed arithmetic, unknown-model errors listing known
    models, registration, price-sheet isolation.
  - `metrics`: hand-computed nearest-rank percentiles, empty-safety,
    registry identity, shared-meter aggregation.
  - integration: chat + stream spans through a full pipeline — exported
    exactly once, redacted at the exporter, root→child trace propagation,
    JSONL flushed to disk on shutdown, post-shutdown drops, exporter-failure
    propagation.
- **Coverage thresholds enforced in CI**: 85% statements / 80% branches /
  85% functions / 85% lines (current: 99 / 96 / 99 / 100).
- Quality gates: `tsc --noEmit`, `eslint`, `prettier --check`, `vitest
--coverage`, `tsup` build — same matrix on Node 20/22/24 via GitHub
  Actions.

## Documentation

| Document                                     | Contents                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System overview with Mermaid diagrams, redaction-before-export rule, module boundaries          |
| [docs/DECISIONS.md](docs/DECISIONS.md)       | 8-entry decision log (injectable clock, structural redaction, Luhn gating, placeholder pricing) |
| [docs/TESTING.md](docs/TESTING.md)           | Test policy, 160-case inventory, invariants                                                     |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md)     | Measured per-request observability overhead (`npm run bench`)                                   |
| [docs/SECURITY.md](docs/SECURITY.md)         | Telemetry exfiltration threat model, known limitations stated plainly                           |
| [docs/RESEARCH.md](docs/RESEARCH.md)         | OTel GenAI conventions, TTFT, pipeline redaction pattern, Luhn classifier                       |

## LangChain.js adapters (optional)

Instrument LangChain models and embeddings with GenAI-convention spans, via
a subpath export:

```bash
npm install genai-otel-kit @langchain/core   # peer dependency, optional
```

```ts
import { Tracer, TracingPipeline, InMemoryExporter } from 'genai-otel-kit'
import { instrumentChatModel, instrumentEmbeddings } from 'genai-otel-kit/langchain'

const tracer = new Tracer()
new TracingPipeline({ tracer, exporter: new InMemoryExporter() })

const traced = instrumentChatModel(model, { tracer, model: 'example-standard' })
const tracedEmbeddings = instrumentEmbeddings(embeddings, { tracer, model: 'example-embedding' })
```

`instrumentChatModel` wraps `invoke` and `stream` with `gen_ai.*` spans
(operation, model, token usage when the provider reports it, TTFT and chunk
counts on streams); `instrumentEmbeddings` wraps `embedDocuments` and
`embedQuery` with batch size and dimensions. Results, chunks and errors pass
through unchanged — the instrumentation is observability only, and the
pipeline's redaction-before-export applies to everything it records. The
adapters are **optional**: `@langchain/core` is an optional peer dependency.
Tested (7 cases) against the real `@langchain/core` interfaces.

## Roadmap

- [ ] OTLP/HTTP bridge exporter example (`toSpanRecord` → SDK `SpanData`)
- [ ] `trackStream` option to capture per-chunk arrival times for jitter
      analysis
- [ ] OpenMetrics/Prometheus exposition of `Meter` snapshots
- [ ] Batch + retry exporter wrapper with bounded queue
- [ ] Optional tokenizer-backed `estimateTokens` (injectable, still no
      runtime deps)
- [ ] Redaction rules for common non-PII identifiers (order/account ids)
      behind an opt-in profile

## License

[MIT](LICENSE) — Copyright (c) 2026 dev-javadmaleki-code.
