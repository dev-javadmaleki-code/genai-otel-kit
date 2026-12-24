import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ConsoleExporter,
  InMemoryExporter,
  JSONLFileExporter,
  Tracer,
  toSpanRecord,
} from '../../src/index.js'
import { spanSnapshot } from '../../src/trace.js'

/** Deterministically recording span factory for exporter tests. */
function finishedSpan(
  name: string,
  attributes: Record<string, string> = {}
): ReturnType<typeof spanSnapshot> {
  const tracer = new Tracer()
  const span = tracer.startSpan(name, { attributes })
  span.set('answer', 42)
  span.setStatus('ok', 'done')
  span.end()
  return spanSnapshot(span)
}

function nonRecordingSpan(name: string): ReturnType<typeof spanSnapshot> {
  const tracer = new Tracer({ sampler: () => false })
  const span = tracer.startSpan(name)
  span.end()
  return spanSnapshot(span)
}

describe('toSpanRecord', () => {
  it('serializes the OTLP-ish subset with stable fields', () => {
    const span = finishedSpan('chat example-standard', { 'gen_ai.request.model': 'm' })
    const record = toSpanRecord(span)
    expect(record).toMatchObject({
      traceId: span.traceId,
      spanId: span.spanId,
      name: 'chat example-standard',
      status: 'ok',
      statusMessage: 'done',
      attributes: { 'gen_ai.request.model': 'm', answer: 42 },
      events: [],
    })
    expect(record.durationMs).not.toBeUndefined()
  })

  it('omits parentId, statusMessage and durationMs when absent', () => {
    const span = finishedSpan('root')
    const json = JSON.parse(JSON.stringify(toSpanRecord(span)))
    expect(json.parentId).toBeUndefined()
    expect(json.statusMessage).toBe('done')
    const unended = spanSnapshot(new Tracer().startSpan('open'))
    const bare = JSON.parse(JSON.stringify(toSpanRecord(unended)))
    expect(bare.parentId).toBeUndefined()
    expect(bare.durationMs).toBeUndefined()
    expect(bare.status).toBe('unset')
  })

  it('includes parentId for child spans', () => {
    const tracer = new Tracer()
    const parent = tracer.startSpan('parent')
    const child = tracer.startSpan('child', { parent })
    child.end()
    parent.end()
    expect(toSpanRecord(spanSnapshot(child)).parentId).toBe(parent.spanId)
  })
})

describe('InMemoryExporter', () => {
  it('collects exported spans in order', async () => {
    const exporter = new InMemoryExporter()
    const a = finishedSpan('a')
    const b = finishedSpan('b')
    await exporter.export([a, b])
    expect(exporter.spans).toEqual([a, b])
  })

  it('reset() empties the collection', async () => {
    const exporter = new InMemoryExporter()
    await exporter.export([finishedSpan('a')])
    expect(exporter.spans).toHaveLength(1)
    exporter.reset()
    expect(exporter.spans).toHaveLength(0)
  })

  it('skips non-recording spans', async () => {
    const exporter = new InMemoryExporter()
    await exporter.export([nonRecordingSpan('ghost'), finishedSpan('real')])
    expect(exporter.spans).toHaveLength(1)
    expect(exporter.spans[0]?.name).toBe('real')
  })

  it('shutdown() resolves as a no-op', async () => {
    await expect(new InMemoryExporter().shutdown()).resolves.toBeUndefined()
  })
})

describe('ConsoleExporter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints one compact JSON line per span via console.log', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const exporter = new ConsoleExporter()
    await exporter.export([finishedSpan('a'), finishedSpan('b')])
    expect(log).toHaveBeenCalledTimes(2)
    const first = log.mock.calls[0]?.[0] as string
    expect(first).toBe(JSON.stringify(JSON.parse(first)))
    const parsed = JSON.parse(first)
    expect(parsed).toMatchObject({ name: 'a', status: 'ok' })
    expect(parsed.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(parsed.events).toEqual([])
  })

  it('respects span.isRecording', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const exporter = new ConsoleExporter()
    await exporter.export([nonRecordingSpan('ghost'), finishedSpan('real')])
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.parse(log.mock.calls[0]?.[0] as string).name).toBe('real')
  })

  it('respects the injected log sink', async () => {
    const log = vi.fn()
    const exporter = new ConsoleExporter({ log })
    await exporter.export([finishedSpan('a')])
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toContain('"name":"a"')
  })

  it('resolves shutdown as a no-op', async () => {
    await expect(new ConsoleExporter().shutdown()).resolves.toBeUndefined()
  })
})

describe('JSONLFileExporter', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'genai-otel-kit-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('writes one JSON line per span after flush()', async () => {
    const file = join(dir, 'trace.jsonl')
    const exporter = new JSONLFileExporter(file)
    await exporter.export([finishedSpan('a'), finishedSpan('b')])
    expect(exporter.pending).toBe(2)
    await exporter.flush()
    expect(exporter.pending).toBe(0)
    const text = await readFile(file, 'utf8')
    const lines = text.split('\n').filter((line) => line.length > 0)
    expect(lines).toHaveLength(2)
    for (const line of lines) {
      const parsed = JSON.parse(line)
      expect(parsed.traceId).toMatch(/^[0-9a-f]{32}$/)
    }
    expect(JSON.parse(lines[0] ?? '{}').name).toBe('a')
  })

  it('appends across multiple flushes', async () => {
    const file = join(dir, 'trace.jsonl')
    const exporter = new JSONLFileExporter(file)
    await exporter.export([finishedSpan('a')])
    await exporter.flush()
    await exporter.export([finishedSpan('b')])
    await exporter.flush()
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.length > 0)
    expect(lines).toHaveLength(2)
  })

  it('shutdown() flushes buffered lines', async () => {
    const file = join(dir, 'trace.jsonl')
    const exporter = new JSONLFileExporter(file)
    await exporter.export([finishedSpan('late')])
    await exporter.shutdown()
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.length > 0)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '{}').name).toBe('late')
  })

  it('skips non-recording spans', async () => {
    const file = join(dir, 'trace.jsonl')
    const exporter = new JSONLFileExporter(file)
    await exporter.export([nonRecordingSpan('ghost'), finishedSpan('real')])
    await exporter.shutdown()
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.length > 0)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '{}').name).toBe('real')
  })

  it('flush() with an empty buffer creates no file', async () => {
    const file = join(dir, 'never.jsonl')
    const exporter = new JSONLFileExporter(file)
    await exporter.flush()
    await expect(readFile(file, 'utf8')).rejects.toThrow()
  })

  it('auto-flushes on the configured interval', async () => {
    const file = join(dir, 'interval.jsonl')
    const exporter = new JSONLFileExporter(file, { flushIntervalMs: 5 })
    await exporter.export([finishedSpan('timer')])
    await vi.waitFor(
      async () => {
        const text = await readFile(file, 'utf8')
        expect(text.split('\n').filter((l) => l.length > 0)).toHaveLength(1)
      },
      { interval: 10, timeout: 2000 }
    )
    await exporter.shutdown()
    expect(exporter.pending).toBe(0)
  })

  it('captures auto-flush write failures in lastError', async () => {
    const exporter = new JSONLFileExporter(join(dir, 'missing-dir', 'x.jsonl'), {
      flushIntervalMs: 5,
    })
    await exporter.export([finishedSpan('doomed')])
    await vi.waitFor(
      () => {
        expect(exporter.lastError).not.toBeUndefined()
      },
      { interval: 10, timeout: 2000 }
    )
    await exporter.shutdown()
  })

  it('shutdown clears a pending auto-flush timer and flushes immediately', async () => {
    const file = join(dir, 'unref.jsonl')
    const exporter = new JSONLFileExporter(file, { flushIntervalMs: 60_000 })
    await exporter.export([finishedSpan('unref')])
    expect(exporter.pending).toBe(1)
    await exporter.shutdown()
    expect(exporter.pending).toBe(0)
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.length > 0)
    expect(lines).toHaveLength(1)
  })
})
