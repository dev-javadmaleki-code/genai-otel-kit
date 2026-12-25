/**
 * Contract tests: the public API surface of the package. These tests fail
 * whenever an exported symbol is removed, renamed or changes its documented
 * behavior — the guarantees downstream users build against.
 */
import { describe, expect, it } from 'vitest'
import * as otel from '../../src/index.js'
import {
  CostTracker,
  InMemoryExporter,
  Redactor,
  Tracer,
  TracingPipeline,
  defaultRules,
  estimateTokens,
  isValidSpanId,
  isValidTraceId,
  newSpanId,
  newTraceId,
  spanSnapshot,
  startLlmCallSpan,
  toSpanRecord,
} from '../../src/index.js'

describe('public API surface', () => {
  it('exports the documented classes and functions', () => {
    expect(typeof Tracer).toBe('function')
    expect(typeof TracingPipeline).toBe('function')
    expect(typeof InMemoryExporter).toBe('function')
    expect(typeof Redactor).toBe('function')
    expect(typeof CostTracker).toBe('function')
    expect(typeof startLlmCallSpan).toBe('function')
    expect(typeof otel.trackStream).toBe('function')
    expect(typeof otel.setLlmUsage).toBe('function')
    expect(typeof estimateTokens).toBe('function')
    expect(typeof isValidTraceId).toBe('function')
    expect(typeof isValidSpanId).toBe('function')
    expect(typeof newTraceId).toBe('function')
    expect(typeof newSpanId).toBe('function')
    expect(typeof spanSnapshot).toBe('function')
    expect(typeof toSpanRecord).toBe('function')
    expect(typeof otel.ConsoleExporter).toBe('function')
    expect(typeof otel.JSONLFileExporter).toBe('function')
    expect(Array.isArray(defaultRules())).toBe(true)
  })

  it('startLlmCallSpan records the GenAI semantic conventions', () => {
    const tracer = new Tracer()
    const span = startLlmCallSpan(tracer, {
      model: 'example-standard',
      operation: 'chat',
      attributes: { 'gen_ai.request.temperature': 0.7 },
    })
    const snapshot = spanSnapshot(span)
    expect(snapshot.name).toBe('chat example-standard')
    expect(snapshot.attributes['gen_ai.operation.name']).toBe('chat')
    expect(snapshot.attributes['gen_ai.request.model']).toBe('example-standard')
    expect(snapshot.attributes['gen_ai.request.temperature']).toBe(0.7)
    span.end()
  })

  it('a finished span flows through the pipeline to the exporter', async () => {
    const exporter = new InMemoryExporter()
    const tracer = new Tracer()
    const pipeline = new TracingPipeline({ tracer, exporter })
    startLlmCallSpan(tracer, { model: 'example-standard', operation: 'chat' }).end()
    await pipeline.shutdown()
    expect(exporter.spans).toHaveLength(1)
    expect(exporter.spans[0]?.name).toBe('chat example-standard')
  })

  it('identifier helpers round-trip', () => {
    const traceId = newTraceId()
    const spanId = newSpanId()
    expect(traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(spanId).toMatch(/^[0-9a-f]{16}$/)
    expect(isValidTraceId(traceId)).toBe(true)
    expect(isValidSpanId(spanId)).toBe(true)
    expect(isValidTraceId('nope')).toBe(false)
    expect(isValidSpanId('nope')).toBe(false)
  })

  it('the default redaction rules cover the documented PII classes', () => {
    const redactor = new Redactor()
    expect(redactor.applyToString('mail me at a.b@c.de')).toContain('[email]')
    expect(redactor.applyToString('call 4111111111111111')).toContain('[card]')
    expect(redactor.applyToString('host 10.0.0.1')).toContain('[ip]')
  })

  it('estimateTokens is deterministic in its input length', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcdefgh')).toBe(2) // 8 chars / 4
    expect(estimateTokens('abcdefgh')).toBe(estimateTokens('abcdefgh'))
  })
})
