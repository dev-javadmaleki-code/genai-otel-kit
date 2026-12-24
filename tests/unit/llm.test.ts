import { describe, expect, it } from 'vitest'
import { GenAIMetrics } from '../../src/metrics.js'
import {
  estimateTokens,
  setLlmUsage,
  startLlmCallSpan,
  trackStream,
  type StreamChunk,
} from '../../src/llm.js'
import { Tracer } from '../../src/trace.js'

/** Fake streaming source yielding chunks after small real delays. */
async function* delayedSource(chunks: string[], delayMs: number): AsyncGenerator<string> {
  for (const chunk of chunks) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
    yield chunk
  }
}

async function collect(source: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of source) out.push(chunk)
  return out
}

describe('startLlmCallSpan', () => {
  it('sets gen_ai.operation.name and gen_ai.request.model', () => {
    const span = startLlmCallSpan(new Tracer(), { model: 'example-standard', operation: 'chat' })
    expect(span.name).toBe('chat example-standard')
    expect(span.attributes).toEqual({
      'gen_ai.operation.name': 'chat',
      'gen_ai.request.model': 'example-standard',
    })
  })

  it('merges caller attributes underneath the semantic ones', () => {
    const span = startLlmCallSpan(new Tracer(), {
      model: 'example-mini',
      operation: 'completion',
      attributes: {
        'gen_ai.request.max_tokens': 256,
        'gen_ai.request.temperature': 0.2,
        'app.feature': 'summarizer',
      },
    })
    expect(span.attributes).toEqual({
      'gen_ai.request.max_tokens': 256,
      'gen_ai.request.temperature': 0.2,
      'app.feature': 'summarizer',
      'gen_ai.operation.name': 'completion',
      'gen_ai.request.model': 'example-mini',
    })
  })

  it('semantic attributes win over caller collisions', () => {
    const span = startLlmCallSpan(new Tracer(), {
      model: 'real-model',
      operation: 'embedding',
      attributes: { 'gen_ai.request.model': 'lies' },
    })
    expect(span.attributes['gen_ai.request.model']).toBe('real-model')
  })

  it('links to a parent span', () => {
    const tracer = new Tracer()
    const parent = tracer.startSpan('request')
    const span = startLlmCallSpan(tracer, {
      model: 'example-premium',
      operation: 'tool_call',
      parent,
    })
    expect(span.parentId).toBe(parent.spanId)
    expect(span.traceId).toBe(parent.traceId)
    expect(span.name).toBe('tool_call example-premium')
  })

  it('respects the tracer sampler', () => {
    const tracer = new Tracer({ sampler: () => false })
    const span = startLlmCallSpan(tracer, { model: 'm', operation: 'chat' })
    expect(span.isRecording).toBe(false)
  })
})

describe('setLlmUsage', () => {
  it('sets input/output tokens and the finish reason', () => {
    const span = new Tracer().startSpan('s')
    setLlmUsage(span, { inputTokens: 120, outputTokens: 80, finishReason: 'stop' })
    expect(span.attributes).toEqual({
      'gen_ai.usage.input_tokens': 120,
      'gen_ai.usage.output_tokens': 80,
      'gen_ai.response.finish_reason': 'stop',
    })
  })

  it('omits the finish reason when not provided', () => {
    const span = new Tracer().startSpan('s')
    setLlmUsage(span, { inputTokens: 1, outputTokens: 2 })
    expect(span.attributes['gen_ai.response.finish_reason']).toBeUndefined()
  })
})

describe('estimateTokens', () => {
  it('uses the ceil(chars / 4) heuristic', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abc')).toBe(1)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('12345678')).toBe(2)
  })
})

describe('trackStream', () => {
  it('passes chunks through untouched and records stream metrics', async () => {
    const span = startLlmCallSpan(new Tracer(), { model: 'm', operation: 'chat' })
    const input = ['Hello ', 'brave ', 'new world!']
    const out = await collect(trackStream(span, delayedSource(input, 2)))
    expect(out).toEqual(input)

    expect(span.attributes['gen_ai.stream.chunks']).toBe(3)
    // 6 + 6 + 10 = 22 chars -> ceil(22 / 4) = 6
    expect(span.attributes['gen_ai.response.estimated_tokens']).toBe(6)
    const ttft = span.attributes['gen_ai.time_to_first_token_ms']
    expect(typeof ttft).toBe('number')
    expect(ttft as number).toBeGreaterThanOrEqual(0)
    expect(span.status).toBe('ok')
    expect(span.endedAt).not.toBeUndefined()
    expect(span.durationMs).not.toBeUndefined()
  })

  it('records events in order: first_chunk then completed', async () => {
    const span = new Tracer().startSpan('s')
    await collect(trackStream(span, delayedSource(['a', 'b'], 1)))
    expect(span.events.map((e) => e.name)).toEqual([
      'gen_ai.stream.first_chunk',
      'gen_ai.stream.completed',
    ])
    expect(span.events[0]?.at).toBeLessThanOrEqual(span.events[1]?.at ?? 0)
  })

  it('counts object chunks but only their text characters', async () => {
    const span = new Tracer().startSpan('s')
    async function* mixed(): AsyncGenerator<StreamChunk> {
      yield 'four' // 4 chars
      yield { text: 'sixsix' } // 6 chars
      yield {} // keep-alive object chunk without text
    }
    const out = await collect(trackStream(span, mixed()))
    expect(out).toHaveLength(3)
    expect(span.attributes['gen_ai.stream.chunks']).toBe(3)
    expect(span.attributes['gen_ai.response.estimated_tokens']).toBe(3) // ceil(10 / 4) = 3
  })

  it('handles empty streams', async () => {
    const span = new Tracer().startSpan('s')
    const out = await collect(trackStream(span, delayedSource([], 0)))
    expect(out).toEqual([])
    expect(span.attributes['gen_ai.stream.chunks']).toBe(0)
    expect(span.attributes['gen_ai.response.estimated_tokens']).toBe(0)
    expect(span.events.map((e) => e.name)).toEqual(['gen_ai.stream.completed'])
    expect(span.status).toBe('ok')
  })

  it('records the exception and rethrows when the source fails', async () => {
    const span = new Tracer().startSpan('s')
    async function* failing(): AsyncGenerator<string> {
      yield 'partial'
      throw new Error('provider exploded')
    }
    const tracker = trackStream(span, failing())
    await expect(tracker.next()).resolves.toEqual({ value: 'partial', done: false })
    await expect(tracker.next()).rejects.toThrow('provider exploded')

    expect(span.status).toBe('error')
    expect(span.statusMessage).toBe('provider exploded')
    expect(span.events.at(-1)?.name).toBe('exception')
    expect(span.events.at(-1)?.attributes).toEqual({
      'exception.type': 'Error',
      'exception.message': 'provider exploded',
    })
    expect(span.endedAt).not.toBeUndefined()
    // failure path: no completion event or token estimate
    expect(span.attributes['gen_ai.response.estimated_tokens']).toBeUndefined()
  })

  it('ends the span when the consumer breaks early', async () => {
    const span = new Tracer().startSpan('s')
    const stream = trackStream(span, delayedSource(['a', 'b', 'c'], 1))
    await stream.next()
    await stream.return(undefined)
    expect(span.endedAt).not.toBeUndefined()
    expect(span.status).toBe('unset')
  })

  it('streams through non-recording spans without recording metrics', async () => {
    const tracer = new Tracer({ sampler: () => false })
    const span = tracer.startSpan('s')
    const out = await collect(trackStream(span, delayedSource(['hello'], 0)))
    expect(out).toEqual(['hello'])
    expect(span.attributes).toEqual({})
    expect(span.endedAt).toBeUndefined()
  })
})

describe('end-to-end wiring with metrics', () => {
  it('feeds GenAIMetrics from span attributes', async () => {
    const metrics = new GenAIMetrics()
    const tracer = new Tracer()
    const span = startLlmCallSpan(tracer, { model: 'example-standard', operation: 'chat' })
    await collect(trackStream(span, delayedSource(['a', 'b'], 1)))
    setLlmUsage(span, { inputTokens: 10, outputTokens: 6, finishReason: 'stop' })

    const ttft = span.attributes['gen_ai.time_to_first_token_ms']
    metrics.recordTTFT(typeof ttft === 'number' ? ttft : -1)
    metrics.recordLatency(span.durationMs ?? -1)
    metrics.recordTokens(10, 6)

    const snapshot = metrics.snapshot()
    expect(snapshot.ttft.count).toBe(1)
    expect(snapshot.latency.count).toBe(1)
    expect(snapshot.tokensIn).toBe(10)
    expect(snapshot.tokensOut).toBe(6)
  })
})
