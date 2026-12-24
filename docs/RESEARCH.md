# Engineering research

Notes grounding the observability design; see `docs/DECISIONS.md` for the decision log.

## OpenTelemetry GenAI semantic conventions

The GenAI working group of the OTel community maintains semantic conventions for LLM spans — `gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`/`output_tokens`, and timing attributes for streaming. This kit adopts the _names_ without the SDK: telemetry can be correlated with — and migrated to — a full OTel setup without renaming, while the package stays dependency-free. The convention names used here were written to be forward-compatible with the evolving spec; renaming churn in early conventions is real, so the mapping lives in exactly one module (`llm.ts`).

## Time-to-first-token as the latency metric that matters

For streaming LLM responses, total request latency hides the user experience: what users perceive is time-to-first-token (TTFT) followed by token cadence. Streaming provider SDKs expose chunk events; the interesting instrumented quantities are TTFT (first chunk) and per-chunk throughput. `trackStream` records `gen_ai.time_to_first_token_ms` on the first chunk and accumulates chunk/char counts so cadence can be derived from the span. This mirrors what production LLM serving stacks (e.g. vLLM's metrics) expose.

## Redaction before export — the pipeline pattern

The OWASP guidance on logging (ASVS V7 and the logging cheat sheet) is consistent on two points: don't log sensitive data in the first place when you can avoid it, and when you must process logs containing user data, scrub at the earliest boundary. Applied to tracing: the boundary is _the pipeline_ — the single choke point through which finished spans reach any sink. Making the redactor mandatory at that choke point converts a security policy into an architecture invariant (D2), which is exactly how this library tests it (redaction-completeness invariant).

## Luhn checksum as a cheap classifier

The Luhn algorithm (ISO/IEC 7812-1) adds one property that a regex alone cannot: it verifies the digit sequence is _probably a card number_ rather than merely _shaped like one_. That single checksum test removes most false positives (order ids, timestamps, invoice numbers) at negligible cost — the check is O(digits) — and is why the card rule ships as Luhn-gated (D3). The same pattern — structural validation as a classifier — generalizes to other PII rules where a checksum or format invariant exists.

## Nearest-rank percentiles vs. histogram buckets

Prometheus-style fixed-bucket histograms are the default in observability tooling, but buckets distort tail quantiles (p99 depends heavily on bucket boundaries). For an in-process, pull-based toolkit, storing observations and computing nearest-rank percentiles over the actual set gives exact quantiles deterministically; the cost is memory linear in observations, which is the documented trade (D7) and the reason the module is scoped to one process.
