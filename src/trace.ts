/**
 * A deliberately small, dependency-free span model that follows the
 * OpenTelemetry tracing data model where it matters for GenAI workloads —
 * trace/span ids, parent links, scalar attributes, events, and status — while
 * staying synchronous and fully unit-testable via an injectable clock.
 *
 * What is intentionally NOT here: context propagation, async instrumentation
 * magic, OTLP wire formats, and processors. See the README section
 * "Spans & the OTel-compatible subset" for how to bridge to a real OTel SDK.
 */

import { isValidTraceId, newSpanId, newTraceId } from './ids.js'

/** Span status, mirroring the OTel `StatusCode` values as plain strings. */
export type SpanStatus = 'unset' | 'ok' | 'error'

/** Attribute values allowed on spans — scalars only, exactly like OTel. */
export type SpanAttributeValue = string | number | boolean

/** Attribute maps accepted by `startSpan` and `Span#setAttributes`. */
export type SpanAttributes = Record<string, SpanAttributeValue>

/** A timestamped event attached to a span. */
export interface SpanEvent {
  /** Event name, e.g. `exception` or `gen_ai.stream.first_chunk`. */
  name: string
  /** Timestamp in milliseconds, taken from the tracer's clock. */
  at: number
  /** Optional scalar attributes captured with the event. */
  attributes?: SpanAttributes
}

/**
 * Construction data for a span. Advanced: `Tracer#startSpan` and
 * {@link spanSnapshot} are the intended entry points; constructing spans
 * directly is supported for testing and bridging to foreign tracers.
 */
export interface SpanInit {
  traceId: string
  spanId: string
  parentId?: string
  name: string
  /** Clock used for `startedAt`, event timestamps, and `endedAt`. */
  clock: () => number
  /** Whether the span records telemetry (the sampler's verdict). */
  isRecording: boolean
  /** Invoked exactly once, when the span ends while recording. */
  onEnd?: (span: Span) => void
  attributes?: SpanAttributes
}

/** Extracts an OTel-style `{ name, message }` pair from any thrown value. */
function describeError(err: unknown): { name: string; message: string } {
  if (err instanceof Error) return { name: err.name, message: err.message }
  if (typeof err === 'object' && err !== null && 'name' in err && 'message' in err) {
    const candidate = err as { name: unknown; message: unknown }
    if (typeof candidate.name === 'string' && typeof candidate.message === 'string') {
      return { name: candidate.name, message: candidate.message }
    }
  }
  return { name: 'Error', message: String(err) }
}

/**
 * A single traced operation.
 *
 * Mutations (`set`, `setAttributes`, `addEvent`, `setStatus`,
 * `recordException`) are no-ops once the span is not recording or has already
 * ended, mirroring OTel SDK behavior: ending a span freezes its content.
 */
export class Span {
  /** Trace id shared by every span in the same trace. */
  readonly traceId: string
  /** Unique id of this span within the trace. */
  readonly spanId: string
  /** Span id of the parent, absent for root spans. */
  readonly parentId?: string
  /** Instrumentation-defined span name, e.g. `chat example-standard`. */
  readonly name: string
  /**
   * `false` when the tracer's sampler rejected the span. Non-recording spans
   * still flow through the API (attributes, events, `end`) but every mutation
   * is a no-op and they are never exported.
   */
  readonly isRecording: boolean
  /** Scalar span attributes. */
  attributes: SpanAttributes = {}
  /** Current status; starts as `unset`. */
  status: SpanStatus = 'unset'
  /** Human-readable status message, set alongside `status`. */
  statusMessage?: string
  /** Timestamped events, in the order they were recorded. */
  events: SpanEvent[] = []
  /** Start timestamp in milliseconds (tracer clock). */
  readonly startedAt: number
  /** End timestamp in milliseconds, set by `end()`. */
  endedAt?: number
  /** `endedAt - startedAt` in milliseconds, set by `end()`. */
  durationMs?: number

  readonly #clock: () => number
  readonly #onEnd?: (span: Span) => void

  constructor(init: SpanInit) {
    this.traceId = init.traceId
    this.spanId = init.spanId
    this.parentId = init.parentId
    this.name = init.name
    this.isRecording = init.isRecording
    this.startedAt = init.clock()
    this.#clock = init.clock
    this.#onEnd = init.onEnd
    if (init.attributes !== undefined) this.attributes = { ...init.attributes }
  }

  /** Sets a single attribute. No-op when not recording or already ended. */
  set(key: string, value: SpanAttributeValue): this {
    if (!this.#canWrite()) return this
    this.attributes[key] = value
    return this
  }

  /** Sets multiple attributes at once. No-op when not recording or ended. */
  setAttributes(attrs: SpanAttributes): this {
    if (!this.#canWrite()) return this
    for (const [key, value] of Object.entries(attrs)) this.attributes[key] = value
    return this
  }

  /** Adds a timestamped event. No-op when not recording or already ended. */
  addEvent(name: string, attributes?: SpanAttributes): this {
    if (!this.#canWrite()) return this
    const event: SpanEvent = { name, at: this.#clock() }
    if (attributes !== undefined) event.attributes = { ...attributes }
    this.events.push(event)
    return this
  }

  /** Sets status and an optional message. No-op when not recording or ended. */
  setStatus(status: SpanStatus, message?: string): this {
    if (!this.#canWrite()) return this
    this.status = status
    if (message !== undefined) this.statusMessage = message
    return this
  }

  /**
   * Records an exception: appends an `exception` event carrying the error
   * name and message (OTel attribute names) and sets status to `error` with
   * the message. Accepts `unknown` so it can be used directly in catch
   * blocks. No-op when not recording or already ended.
   */
  recordException(err: unknown): this {
    if (!this.#canWrite()) return this
    const { name, message } = describeError(err)
    this.addEvent('exception', {
      'exception.type': name,
      'exception.message': message,
    })
    this.setStatus('error', message)
    return this
  }

  /**
   * Ends the span and returns its duration in milliseconds.
   *
   * Idempotent: a second call — or a first call on a non-recording span — is
   * a no-op that returns `0`. Ending a recording span notifies the tracer's
   * `onFinish` hooks exactly once.
   */
  end(attrs?: SpanAttributes): number {
    if (!this.isRecording || this.endedAt !== undefined) return 0
    if (attrs !== undefined) this.setAttributes(attrs)
    this.endedAt = this.#clock()
    this.durationMs = this.endedAt - this.startedAt
    this.#onEnd?.(this)
    return this.durationMs
  }

  #canWrite(): boolean {
    return this.isRecording && this.endedAt === undefined
  }
}

/** Options accepted by the `Tracer` constructor. */
export interface TracerOptions {
  /** Injectable clock in milliseconds; defaults to `Date.now`. */
  clock?: () => number
  /**
   * Sampling hook, called once per `startSpan` with the span name. Returning
   * `false` creates a non-recording span: same API, all no-ops, never
   * exported.
   */
  sampler?: (name: string) => boolean
  /**
   * When `true`, every root span started by this tracer shares one trace id
   * (allocated lazily on the first root span). When a string, that value is
   * used as the shared trace id and must be valid
   * (`isValidTraceId`). Useful for grouping many root spans — a request, a
   * session, a batch — into one trace.
   */
  sharedTraceId?: boolean | string
}

/** Options accepted by `Tracer#startSpan`. */
export interface StartSpanOptions {
  /** Initial attributes copied onto the span. */
  attributes?: SpanAttributes
  /** Parent span; the child inherits its trace id and links its span id. */
  parent?: Span
  /**
   * Force a fresh trace: the returned span gets a new trace id and no parent,
   * even when `parent` is supplied.
   */
  root?: boolean
}

/**
 * Creates spans. A tracer owns the clock, the sampler, root trace id
 * allocation, and the `onFinish` hook registry that powers
 * `TracingPipeline`.
 */
export class Tracer {
  readonly #clock: () => number
  readonly #sampler: ((name: string) => boolean) | undefined
  readonly #sharedTraceId: boolean | string
  #sharedTraceIdValue: string | undefined
  readonly #finishHooks: Array<(span: Span) => void> = []

  constructor(opts: TracerOptions = {}) {
    this.#clock = opts.clock ?? Date.now
    this.#sampler = opts.sampler
    this.#sharedTraceId = opts.sharedTraceId ?? false
    if (typeof this.#sharedTraceId === 'string') {
      if (!isValidTraceId(this.#sharedTraceId)) {
        throw new TypeError(
          `sharedTraceId must be a valid trace id (32 lowercase hex chars), got: ${JSON.stringify(this.#sharedTraceId)}`
        )
      }
      this.#sharedTraceIdValue = this.#sharedTraceId
    }
  }

  /** The clock this tracer hands to every span it creates. */
  get clock(): () => number {
    return this.#clock
  }

  /**
   * Starts a span. Child spans (a `parent` without `root: true`) share the
   * parent's trace id and get a fresh span id plus `parentId`; root spans get
   * a brand-new trace id (or the tracer's shared one).
   */
  startSpan(name: string, opts: StartSpanOptions = {}): Span {
    const parent = opts.parent
    const asChild = parent !== undefined && opts.root !== true
    const traceId = asChild ? parent.traceId : this.#nextRootTraceId()
    const parentId = asChild ? parent.spanId : undefined
    const isRecording = this.#sampler === undefined ? true : this.#sampler(name)
    return new Span({
      traceId,
      spanId: newSpanId(),
      parentId,
      name,
      clock: this.#clock,
      isRecording,
      onEnd: (span) => this.#notifyFinish(span),
      attributes: opts.attributes,
    })
  }

  /**
   * Registers a hook invoked whenever a recording span created by this tracer
   * ends. Returns an unregister function. Non-recording spans never trigger
   * hooks, and spans that ended before registration are not replayed.
   * Hook errors are swallowed: instrumentation must never break the app.
   */
  onFinish(hook: (span: Span) => void): () => void {
    this.#finishHooks.push(hook)
    return () => {
      const index = this.#finishHooks.indexOf(hook)
      if (index !== -1) this.#finishHooks.splice(index, 1)
    }
  }

  #nextRootTraceId(): string {
    if (this.#sharedTraceId === false) return newTraceId()
    this.#sharedTraceIdValue ??= newTraceId()
    return this.#sharedTraceIdValue
  }

  #notifyFinish(span: Span): void {
    for (const hook of [...this.#finishHooks]) {
      try {
        hook(span)
      } catch {
        // A misbehaving hook must never break the span lifecycle.
      }
    }
  }
}

/**
 * Creates an ended copy of a finished span, optionally passing the
 * attributes object, each event's attributes object, and the status message
 * through `transform` — the hook `TracingPipeline` uses to redact before
 * export. The source span is never mutated; the snapshot is frozen in the
 * ended state, so mutating or re-ending it is a no-op.
 */
export function spanSnapshot(span: Span, transform?: (value: unknown) => unknown): Span {
  const applied = transform ?? ((value: unknown) => value)
  const snapshot = new Span({
    traceId: span.traceId,
    spanId: span.spanId,
    parentId: span.parentId,
    name: span.name,
    clock: () => span.startedAt,
    isRecording: span.isRecording,
    attributes: transformAttributes(applied, span.attributes),
  })
  snapshot.status = span.status
  const message = applied(span.statusMessage)
  snapshot.statusMessage = typeof message === 'string' ? message : span.statusMessage
  snapshot.events = span.events.map((event) => ({
    name: event.name,
    at: event.at,
    attributes:
      event.attributes === undefined ? undefined : transformAttributes(applied, event.attributes),
  }))
  snapshot.endedAt = span.endedAt
  snapshot.durationMs = span.durationMs
  return snapshot
}

function transformAttributes(
  transform: (value: unknown) => unknown,
  attrs: SpanAttributes
): SpanAttributes {
  const transformed = transform(attrs)
  if (typeof transformed === 'object' && transformed !== null && !Array.isArray(transformed)) {
    return transformed as SpanAttributes
  }
  return attrs
}
