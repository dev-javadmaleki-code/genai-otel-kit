/**
 * Span exporters and the tracing pipeline.
 *
 * The exporter contract is intentionally tiny — `export(spans)` plus an
 * optional `shutdown()` — so wrapping a real OpenTelemetry `SpanExporter`
 * (OTLP/HTTP, OTLP/gRPC, Zipkin, …) is a ten-line adapter, and the built-in
 * exporters (in-memory, console JSON lines, JSONL file) cover development,
 * logs-as-telemetry, and zero-infra collection.
 *
 * `TracingPipeline` is the composition point: it listens for finished spans
 * on a `Tracer`, snapshots them through a `Redactor` (redaction always runs
 * before export), and hands the redacted snapshots to the exporter.
 */

import { appendFile } from 'node:fs/promises'
import type { Redactor } from './redact.js'
import { spanSnapshot } from './trace.js'
import type { Span, SpanAttributes, SpanEvent, SpanStatus, Tracer } from './trace.js'

/**
 * Serialized span shape emitted by every exporter — an OTLP-ish subset with
 * stable key order. `undefined` optional fields are omitted by
 * `JSON.stringify`, so root spans simply have no `parentId` key.
 */
export interface SpanRecord {
  traceId: string
  spanId: string
  parentId?: string
  name: string
  status: SpanStatus
  statusMessage?: string
  durationMs?: number
  attributes: SpanAttributes
  events: SpanEvent[]
}

/** Converts a span into its serializable record form. */
export function toSpanRecord(span: Span): SpanRecord {
  const record: SpanRecord = {
    traceId: span.traceId,
    spanId: span.spanId,
    name: span.name,
    status: span.status,
    attributes: span.attributes,
    events: span.events,
  }
  if (span.parentId !== undefined) record.parentId = span.parentId
  if (span.statusMessage !== undefined) record.statusMessage = span.statusMessage
  if (span.durationMs !== undefined) record.durationMs = span.durationMs
  return record
}

/**
 * Exporter contract. `export` may be called concurrently; `shutdown` (when
 * present) is called exactly once by `TracingPipeline#shutdown` after a final
 * flush.
 */
export interface SpanExporter {
  export(spans: Span[]): Promise<void>
  shutdown?(): Promise<void>
}

/**
 * Collects exported spans in memory. Perfect for tests and for ad-hoc
 * inspection during development; `reset()` empties the collection.
 */
export class InMemoryExporter implements SpanExporter {
  /** Exported recording spans, in export order. */
  readonly spans: Span[] = []

  async export(spans: Span[]): Promise<void> {
    for (const span of spans) {
      if (span.isRecording) this.spans.push(span)
    }
  }

  async shutdown(): Promise<void> {}

  /** Empties the collected spans. */
  reset(): void {
    this.spans.length = 0
  }
}

/** Options for `ConsoleExporter`. */
export interface ConsoleExporterOptions {
  /**
   * Line sink. Defaults to `console.log`, resolved at call time so test spies
   * installed after construction are still honored.
   */
  log?: (line: string) => void
}

/**
 * Prints one compact JSON line per span to the console (one
 * `console.log(JSON.stringify(record))` call per span) — logs-as-telemetry
 * with zero infrastructure.
 */
export class ConsoleExporter implements SpanExporter {
  readonly #log: (line: string) => void

  constructor(opts: ConsoleExporterOptions = {}) {
    this.#log = opts.log ?? ((line) => console.log(line))
  }

  async export(spans: Span[]): Promise<void> {
    for (const span of spans) {
      if (!span.isRecording) continue
      this.#log(JSON.stringify(toSpanRecord(span)))
    }
  }

  async shutdown(): Promise<void> {}
}

/** Options for `JSONLFileExporter`. */
export interface JSONLFileExporterOptions {
  /**
   * Auto-flush interval in milliseconds. `0` (default) disables the timer:
   * buffered lines are written only on explicit `flush()` or `shutdown()`.
   * A positive value schedules an unref'd timer after each `export`, so the
   * process can still exit.
   */
  flushIntervalMs?: number
}

/**
 * Appends exported spans as JSON lines to a local file. Lines are buffered
 * in memory and written with `node:fs/promises` `appendFile` on `flush()`,
 * `shutdown()`, or the auto-flush timer. Inspect `pending` to see how many
 * lines are buffered.
 */
export class JSONLFileExporter implements SpanExporter {
  readonly #filePath: string
  readonly #flushIntervalMs: number
  #buffer: string[] = []
  #timer: NodeJS.Timeout | undefined
  #lastError: unknown

  constructor(filePath: string, opts: JSONLFileExporterOptions = {}) {
    this.#filePath = filePath
    this.#flushIntervalMs = opts.flushIntervalMs ?? 0
  }

  /** Number of buffered lines not yet written to disk. */
  get pending(): number {
    return this.#buffer.length
  }

  /**
   * Error captured by the last background auto-flush, if any. Explicit
   * `flush()`/`shutdown()` calls reject directly instead.
   */
  get lastError(): unknown {
    return this.#lastError
  }

  async export(spans: Span[]): Promise<void> {
    for (const span of spans) {
      if (!span.isRecording) continue
      this.#buffer.push(JSON.stringify(toSpanRecord(span)))
    }
    if (this.#flushIntervalMs > 0 && this.#timer === undefined) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined
        void this.flush().catch((err: unknown) => {
          this.#lastError = err
        })
      }, this.#flushIntervalMs)
      this.#timer.unref()
    }
  }

  /**
   * Writes all buffered lines (one trailing newline per line) to the file
   * with a single `appendFile`. Safe to call concurrently; a flush racing the
   * auto-flush timer never duplicates lines because the buffer is claimed
   * synchronously before awaiting the write.
   */
  async flush(): Promise<void> {
    if (this.#buffer.length === 0) return
    const lines = `${this.#buffer.join('\n')}\n`
    this.#buffer = []
    await appendFile(this.#filePath, lines, 'utf8')
  }

  async shutdown(): Promise<void> {
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
    await this.flush()
  }
}

/** Options for `TracingPipeline`. */
export interface TracingPipelineOptions {
  /** Tracer whose finished spans feed the pipeline. */
  tracer: Tracer
  /** Exporter receiving redacted span snapshots. */
  exporter: SpanExporter
  /**
   * Redactor applied to span attributes, event attributes, and the status
   * message before export. When omitted, no redaction runs — only appropriate
   * for telemetry that is guaranteed to contain no user content.
   */
  redactor?: Redactor
}

/**
 * Wires a `Tracer` to a `SpanExporter` with redaction in between.
 *
 * Finished spans are queued on end and drained asynchronously: one
 * `export()` call per drain batch, each span exported exactly once. `flush()`
 * awaits everything finished so far; `shutdown()` stops intake, flushes, and
 * cascades into `exporter.shutdown()`. Spans ended after `shutdown()` are
 * dropped.
 */
export class TracingPipeline {
  readonly #tracer: Tracer
  readonly #exporter: SpanExporter
  readonly #redactor: Redactor | undefined
  readonly #unregister: () => void
  #queue: Span[] = []
  #drainTail: Promise<void> = Promise.resolve()
  #lastError: unknown
  #closed = false

  constructor(opts: TracingPipelineOptions) {
    this.#tracer = opts.tracer
    this.#exporter = opts.exporter
    this.#redactor = opts.redactor
    this.#unregister = opts.tracer.onFinish((span) => this.#enqueue(span))
  }

  /** The tracer feeding this pipeline. */
  get tracer(): Tracer {
    return this.#tracer
  }

  /**
   * Awaits until every span finished before this call has been exported.
   * Re-throws the first export error captured since the last flush.
   */
  async flush(): Promise<void> {
    for (;;) {
      await this.#drainTail
      if (this.#queue.length === 0) break
    }
    this.#throwIfFailed()
  }

  /**
   * Stops intake, flushes everything finished so far, and shuts the exporter
   * down. The exporter's `shutdown()` runs even when flushing fails, so
   * buffers are not leaked.
   */
  async shutdown(): Promise<void> {
    this.#closed = true
    this.#unregister()
    try {
      await this.flush()
    } finally {
      await this.#exporter.shutdown?.()
    }
  }

  #enqueue(span: Span): void {
    if (this.#closed) return
    this.#queue.push(span)
    this.#drainTail = this.#drainTail
      .then(() => this.#drainOne())
      .catch((err: unknown) => {
        this.#lastError = err
      })
  }

  async #drainOne(): Promise<void> {
    if (this.#queue.length === 0) return
    const batch = this.#queue.splice(0, this.#queue.length)
    const snapshots = batch.map((span) => spanSnapshot(span, this.#transform))
    await this.#exporter.export(snapshots)
  }

  #transform = (value: unknown): unknown => {
    return this.#redactor === undefined ? value : this.#redactor.apply(value)
  }

  #throwIfFailed(): void {
    if (this.#lastError === undefined) return
    const err = this.#lastError
    this.#lastError = undefined
    throw err
  }
}
