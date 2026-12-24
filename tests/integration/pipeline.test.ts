import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  InMemoryExporter,
  JSONLFileExporter,
  Redactor,
  Tracer,
  TracingPipeline,
  setLlmUsage,
  startLlmCallSpan,
  trackStream,
  type StreamChunk,
} from '../../src/index.js'

async function collect(source: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of source) out.push(chunk)
  return out
}

describe('TracingPipeline (in-memory + redaction)', () => {
  it('exports a chat and a streaming span exactly once, redacted, with trace propagation', async () => {
    const tracer = new Tracer()
    const exporter = new InMemoryExporter()
    const redactor = new Redactor({ keysToSkip: ['app.controlled.contact'] })
    const pipeline = new TracingPipeline({ tracer, exporter, redactor })

    // 1. A chat call whose attributes carry user content.
    const chat = startLlmCallSpan(tracer, {
      model: 'example-standard',
      operation: 'chat',
      attributes: {
        'gen_ai.request.max_tokens': 128,
        'app.user.contact': 'user@example.com',
        'app.controlled.contact': 'user@example.com',
      },
    })
    setLlmUsage(chat, { inputTokens: 210, outputTokens: 90, finishReason: 'stop' })
    chat.setStatus('ok', 'done for user@example.com')

    // 2. A child streaming span under the chat span.
    const stream = startLlmCallSpan(tracer, {
      model: 'example-standard',
      operation: 'completion',
      parent: chat,
    })
    async function* source(): AsyncGenerator<string> {
      yield 'The answer '
      yield 'is 42, '
      yield 'contact user@example.com for details.'
    }
    const chunks = await collect(trackStream(stream, source()))
    expect(chunks).toHaveLength(3)

    chat.end()
    stream.end()
    await pipeline.flush()

    // Exactly once: each span id appears once in the exporter.
    const exportedIds = exporter.spans.map((span) => span.spanId)
    expect(exportedIds).toHaveLength(2)
    expect(new Set(exportedIds).size).toBe(2)
    expect(exportedIds).toContain(chat.spanId)
    expect(exportedIds).toContain(stream.spanId)

    const exportedChat = exporter.spans.find((span) => span.spanId === chat.spanId)
    const exportedStream = exporter.spans.find((span) => span.spanId === stream.spanId)
    expect(exportedChat).toBeDefined()
    expect(exportedStream).toBeDefined()

    // Attributes redacted before export.
    expect(exportedChat?.attributes['app.user.contact']).toBe('[email]')
    expect(exportedChat?.attributes['gen_ai.usage.input_tokens']).toBe(210)
    // keysToSkip preserved the allow-listed attribute verbatim.
    expect(exportedChat?.attributes['app.controlled.contact']).toBe('user@example.com')
    // Status message redacted too.
    expect(exportedChat?.statusMessage).toBe('done for [email]')

    // Trace id propagation root -> child.
    expect(exportedStream?.traceId).toBe(exportedChat?.traceId)
    expect(exportedStream?.parentId).toBe(exportedChat?.spanId)
    // Stream metrics made it through.
    expect(exportedStream?.attributes['gen_ai.stream.chunks']).toBe(3)
    // 11 + 7 + 37 = 55 chars -> ceil(55 / 4) = 15? no: ceil(13.75) = 14
    expect(exportedStream?.attributes['gen_ai.response.estimated_tokens']).toBe(14)
    // The pipeline exports snapshots, not live spans: the originals stay
    // un-redacted in memory.
    expect(chat.attributes['app.user.contact']).toBe('user@example.com')

    await pipeline.shutdown()
    expect(exporter.spans).toHaveLength(2) // shutdown does not re-export
  })

  it('redacts event attributes and records error streams', async () => {
    const tracer = new Tracer()
    const exporter = new InMemoryExporter()
    const pipeline = new TracingPipeline({
      tracer,
      exporter,
      redactor: new Redactor(),
    })
    const span = tracer.startSpan('tool_call example-standard')
    span.addEvent('attempt', { note: 'retry for user@example.com' })

    async function* failing(): AsyncGenerator<string> {
      yield 'partial '
      throw new Error('upstream failed, wrote to 10.0.0.99')
    }
    const tracker = trackStream(span, failing())
    await tracker.next()
    await expect(tracker.next()).rejects.toThrow('upstream failed')
    await pipeline.flush()

    const exported = exporter.spans.find((s) => s.spanId === span.spanId)
    expect(exported).toBeDefined()
    expect(exported?.status).toBe('error')
    expect(exported?.statusMessage).toBe('upstream failed, wrote to [ip]')
    const attempt = exported?.events.find((e) => e.name === 'attempt')
    expect(attempt?.attributes?.note).toBe('retry for [email]')
    const exception = exported?.events.find((e) => e.name === 'exception')
    expect(exception).toBeDefined()
    await pipeline.shutdown()
  })

  it('exports redacted snapshots while original spans keep their data', async () => {
    const tracer = new Tracer()
    const exporter = new InMemoryExporter()
    const pipeline = new TracingPipeline({
      tracer,
      exporter,
      redactor: new Redactor(),
    })
    const span = tracer.startSpan('s', { attributes: { secret: 'Bearer abcdefghijklmnop' } })
    span.end()
    await pipeline.flush()
    expect(exporter.spans[0]?.attributes.secret).toBe('[token]')
    expect(span.attributes.secret).toBe('Bearer abcdefghijklmnop')
    await pipeline.shutdown()
  })
})

describe('TracingPipeline (sampling and lifecycle)', () => {
  it('never exports non-recording spans', async () => {
    const tracer = new Tracer({ sampler: (name) => name !== 'healthcheck' })
    const exporter = new InMemoryExporter()
    const pipeline = new TracingPipeline({ tracer, exporter })
    tracer.startSpan('healthcheck').end()
    const work = tracer.startSpan('chat example-standard')
    work.end()
    await pipeline.flush()
    expect(exporter.spans.map((span) => span.name)).toEqual(['chat example-standard'])
    await pipeline.shutdown()
  })

  it('drops spans ended after shutdown', async () => {
    const tracer = new Tracer()
    const exporter = new InMemoryExporter()
    const pipeline = new TracingPipeline({ tracer, exporter })
    const before = tracer.startSpan('before')
    before.end()
    await pipeline.shutdown()
    const after = tracer.startSpan('after')
    after.end()
    await pipeline.flush()
    expect(exporter.spans.map((span) => span.name)).toEqual(['before'])
  })

  it('re-throws exporter failures from flush once, then recovers', async () => {
    const tracer = new Tracer()
    const exportImpl = vi.fn(async () => {
      throw new Error('export exploded')
    })
    const pipeline = new TracingPipeline({ tracer, exporter: { export: exportImpl } })
    tracer.startSpan('doomed').end()
    await expect(pipeline.flush()).rejects.toThrow('export exploded')
    // The captured error is cleared; a later flush of nothing succeeds.
    await expect(pipeline.flush()).resolves.toBeUndefined()
    await expect(pipeline.shutdown()).resolves.toBeUndefined()
  })

  it('cascades shutdown into the exporter even when flush fails', async () => {
    const tracer = new Tracer()
    const exporter = {
      export: async () => {
        throw new Error('export exploded')
      },
      shutdown: vi.fn(async () => {}),
    }
    const pipeline = new TracingPipeline({ tracer, exporter })
    tracer.startSpan('doomed').end()
    await expect(pipeline.shutdown()).rejects.toThrow('export exploded')
    expect(exporter.shutdown).toHaveBeenCalledTimes(1)
  })

  it('exposes the tracer it was built from', () => {
    const tracer = new Tracer()
    const pipeline = new TracingPipeline({ tracer, exporter: new InMemoryExporter() })
    expect(pipeline.tracer).toBe(tracer)
    return pipeline.shutdown()
  })

  it('forwards spans un-redacted when no redactor is configured', async () => {
    const tracer = new Tracer()
    const exporter = new InMemoryExporter()
    const pipeline = new TracingPipeline({ tracer, exporter })
    const span = tracer.startSpan('s', { attributes: { contact: 'user@example.com' } })
    span.end()
    await pipeline.flush()
    expect(exporter.spans[0]?.attributes.contact).toBe('user@example.com')
    await pipeline.shutdown()
  })
})

describe('TracingPipeline (JSONL file exporter)', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'genai-otel-kit-pipeline-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('shutdown flushes the JSONL exporter to disk with redacted lines', async () => {
    const file = join(dir, 'traces.jsonl')
    const tracer = new Tracer()
    const exporter = new JSONLFileExporter(file)
    const pipeline = new TracingPipeline({
      tracer,
      exporter,
      redactor: new Redactor(),
    })

    const chat = startLlmCallSpan(tracer, {
      model: 'example-mini',
      operation: 'chat',
      attributes: { 'app.user': 'user@example.com' },
    })
    setLlmUsage(chat, { inputTokens: 11, outputTokens: 7 })
    chat.end()
    // No explicit flush: shutdown must reach the disk.
    await pipeline.shutdown()

    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.length > 0)
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0] ?? '{}')
    expect(record.name).toBe('chat example-mini')
    expect(record.attributes['app.user']).toBe('[email]')
    expect(record.attributes['gen_ai.usage.input_tokens']).toBe(11)
    expect(record.traceId).toBe(chat.traceId)
    expect(exporter.pending).toBe(0)
  })
})
