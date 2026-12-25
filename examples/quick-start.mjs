/**
 * Quick start: trace one chat call and one embedding call with GenAI
 * semantic-convention spans, then export and inspect them — fully offline.
 *
 * Run:  npm run build && node examples/quick-start.mjs
 */
import {
  InMemoryExporter,
  Redactor,
  Tracer,
  TracingPipeline,
  setLlmUsage,
  spanSnapshot,
  startLlmCallSpan,
  trackStream,
} from '../dist/index.js'

const exporter = new InMemoryExporter()
const tracer = new Tracer()
// redaction runs before anything leaves the process — the email in the
// prompt below never reaches the exporter
const pipeline = new TracingPipeline({ tracer, exporter, redactor: new Redactor() })

// --- 1. a chat call span ---------------------------------------------------
const span = startLlmCallSpan(tracer, {
  model: 'example-standard',
  operation: 'chat',
  attributes: { 'gen_ai.request.note': 'contact ops@example.com for details' },
})
setLlmUsage(span, { inputTokens: 21, outputTokens: 7 })
span.end()

// --- 2. a streaming call ---------------------------------------------------
async function* source() {
  yield 'Hel'
  yield { text: 'lo,' }
  yield ' world!'
}
const streamSpan = startLlmCallSpan(tracer, { model: 'example-standard', operation: 'chat' })
for await (const chunk of trackStream(streamSpan, source())) {
  process.stdout.write(chunk.text ?? chunk)
}
process.stdout.write('\n')
streamSpan.end()

await pipeline.shutdown()

for (const span of exporter.spans) {
  const snapshot = spanSnapshot(span)
  console.log(snapshot.name, {
    model: snapshot.attributes['gen_ai.request.model'],
    inputTokens: snapshot.attributes['gen_ai.usage.input_tokens'],
    chunks: snapshot.attributes['gen_ai.stream.chunks'],
    note: snapshot.attributes['gen_ai.request.note'], // email is redacted
  })
}
