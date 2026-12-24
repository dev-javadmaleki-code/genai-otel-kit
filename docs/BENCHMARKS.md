# Benchmarks

## Environment

| Item     | Value                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| Runtime  | Node.js v24.23.0 (development/CI container)                                                                     |
| OS       | Linux (GitHub-hosted-class container)                                                                           |
| Date     | 2026-12-24                                                                                                      |
| Engine   | tinybench (warm-up 10 iterations, 500 ms measurement window per task)                                           |
| Payloads | 4-sentence prose with mixed PII (email, Luhn-valid card, phone, API-key-shaped secret); 50-chunk object streams |

Reproduce:

```bash
npm install
npm run build
npm run bench
```

## Results (measured 2026-12-24)

| Benchmark                                                  |    ops/sec | avg (ms) | p99 (ms) |
| ---------------------------------------------------------- | ---------: | -------: | -------: |
| span lifecycle: startSpan → set → end                      |    479,691 |   0.0024 |   0.0102 |
| Redactor.applyToString on PII prose (4 rules, 4 sentences) |    309,218 |   0.0034 |   0.0073 |
| LLM call span + 50-chunk tracked stream                    |     51,722 |   0.0203 |   0.0335 |
| id generation: newTraceId + newSpanId                      |    554,833 |   0.0021 |   0.0108 |
| estimateTokens on 1 KB text (pure)                         | 19,785,231 |       ~0 |   0.0001 |
| CostTracker.estimate with default pricing (pure)           |  2,540,597 |   0.0004 |   0.0007 |

## Reading the numbers

- **The per-request observability tax is single-digit microseconds.** A full span lifecycle costs ~2.4 µs; redacting PII-bearing prose costs ~3.4 µs; an instrumented 50-chunk LLM stream costs ~20 µs total (span + TTFT capture + per-chunk bookkeeping ≈ 0.4 µs/chunk). Against any real LLM call (hundreds of milliseconds), instrumentation overhead is unmeasurable at the request level.
- **Redaction cost is one regex pass per rule over string values only** — the sample text triggers email, phone and card rules (Luhn check included) and still clears 300k ops/s. Redaction is what you should _not_ skip for privacy; it is not what makes telemetry slow.
- **ID generation is crypto-random** (`node:crypto` `randomBytes`) and still >500k pairs/sec — trace/span id minting is not a bottleneck at any realistic request rate.
- **What these numbers do not cover:** exporter I/O (console/file/OTLP transport), which is bounded by the sink, not this kit — the pipeline hands exporters finished, already-redacted snapshots.
