# Security review

Threat model: this kit sits on the telemetry path of an LLM application — the highest-risk position in the stack for data exfiltration, because spans naturally capture prompts, responses, error strings and provider metadata.

## Findings and mitigations

**Telemetry data exfiltration — redaction is structural, not optional.** The single most important property: the `TracingPipeline` runs every finished span through the `Redactor` _before_ any exporter sees it (D2). Attributes, event attributes and status messages all pass. The default rules cover emails, phone numbers, Luhn-valid card numbers (D3 — look-alike digit runs survive, so order numbers stay useful) and API-key-shaped secrets; exact key names can be exempted. Input structures are never mutated.

**Known limitation, stated plainly:** redaction is rule-based on _values_ — a prompt containing novel PII (an unusual ID format, a name in free text) is not detected. Rule-based redaction reduces leakage; it does not eliminate it. Treat exported telemetry as sensitive anyway: redaction is a mitigation layer, not a DLP product.

**Secrets in code.** The kit stores no credentials itself. The cost module takes an operator-supplied price sheet — if your price sheet is confidential (enterprise rates), treat it as configuration, not telemetry; it never enters spans or exporter output.

**File exporter.** `JSONLFileExporter` appends to a path the operator names. Spans on disk are still telemetry — the file inherits the process's umask; directory permissions are the operator's control point. No path components derive from span content.

**Supply chain.** Zero runtime dependencies; the dev-only tree (vitest, eslint, prettier, tsup, TypeScript, tinybench, `@types/node`) is lockfile-pinned and audited on install. No postinstall scripts. Randomness for ids uses `node:crypto` `randomBytes` (CSPRNG).

**Denial of service.** All hot paths are bounded and linear (see `docs/BENCHMARKS.md`): span lifecycle ~2.4 µs, redaction ~3.4 µs on PII prose. Nearest-rank percentiles store observations in memory — a histogram metric fed unbounded distinct values grows with it; use counters for unbounded streams.
