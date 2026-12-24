/**
 * genai-otel-kit benchmark suite.
 *
 * Run with:  npm run build && npm run bench
 *
 * Uses tinybench directly (warm-up iterations before measurement). All
 * benchmarks exercise the public API from dist/index.js. The redaction and
 * tracing paths are the ones a production middleware would execute per
 * request, so their per-call overhead is the interesting number.
 */
import { Bench } from 'tinybench'
import {
  CostTracker,
  Redactor,
  Tracer,
  estimateTokens,
  newSpanId,
  newTraceId,
  startLlmCallSpan,
  trackStream,
} from '../dist/index.js'

/** Realistic mixed prose with PII sprinkled in (emails, cards, phone, API key). */
const PII_TEXT = [
  'The customer wrote from john.doe42@example.com about invoice 88123',
  'on card 4111 1111 1111 1111 and asked us to call +1 (555) 123-4567.',
  'Their API key sk-benchmark-fixture-0123456789-abcdefgh was rotated today.',
  'No sensitive data in this line at all, just ordinary prose to dilute.',
].join(' ')

/** Streamed response chunks for the trackStream pipeline. */
function streamSource(chunkCount) {
  const chunks = []
  for (let i = 0; i < chunkCount; i++) chunks.push({ text: `chunk ${i} with some content. ` })
  return chunks
}

const bench = new Bench({ warmupIterations: 10, time: 500 })

bench
  .add('span lifecycle: startSpan → set → end', () => {
    const tracer = new Tracer()
    const span = tracer.startSpan('bench.op', { attributes: { 'http.method': 'GET' } })
    span.set('bench.counter', 1)
    span.end()
  })
  .add('Redactor.applyToString on PII prose (4 rules, 4 sentences)', () => {
    const redactor = new Redactor()
    const out = redactor.applyToString(PII_TEXT)
    if (out === PII_TEXT) throw new Error('redaction must change the text')
  })
  .add('estimateTokens on 1 KB text (pure)', () => {
    const tokens = estimateTokens(PII_TEXT.repeat(3))
    if (tokens < 100) throw new Error('token estimate must be plausible')
  })
  .add('CostTracker.estimate with default pricing (pure)', () => {
    const tracker = new CostTracker()
    // default pricing ships example tables only — real deployments
    // registerModel() their actual models
    const estimate = tracker.estimate('example-standard', {
      inputTokens: 500,
      outputTokens: 1200,
    })
    if (estimate.totalCostUsd <= 0) throw new Error('cost must be positive')
  })
  .add('id generation: newTraceId + newSpanId', () => {
    const traceId = newTraceId()
    const spanId = newSpanId()
    if (traceId.length === 0 || spanId.length === 0) throw new Error('ids must be non-empty')
  })
  .add('LLM call span + 50-chunk tracked stream', async () => {
    const tracer = new Tracer()
    const span = startLlmCallSpan(tracer, {
      model: 'example-standard',
      operation: 'chat',
      requestAttributes: { max_tokens: 256 },
    })
    let chars = 0
    for await (const chunk of trackStream(span, streamSource(50))) {
      chars += chunk.text?.length ?? 0
    }
    if (chars === 0) throw new Error('stream must pass chunks through')
  })

await bench.run()

console.log('payloads: 4-sentence PII prose; 50-chunk object streams\n')
const header =
  'benchmark'.padEnd(52) +
  'ops/sec'.padStart(12) +
  '  avg (ms)'.padStart(12) +
  '  p99 (ms)'.padStart(10)
console.log(header)
console.log('-'.repeat(header.length))
for (const task of bench.tasks) {
  const result = task.result
  if (result === undefined || result.state !== 'completed') {
    console.log(`${task.name.padEnd(52)}${result?.state ?? 'skipped'}`)
    continue
  }
  const ops = Math.round(result.throughput.mean)
  console.log(
    task.name.padEnd(52) +
      ops.toLocaleString().padStart(12) +
      result.latency.mean.toFixed(4).padStart(12) +
      result.latency.p99.toFixed(4).padStart(10)
  )
}
