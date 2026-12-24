/**
 * GenAI instrumentation helpers.
 *
 * These functions map common LLM operations onto spans using attribute names
 * modeled on the OpenTelemetry GenAI semantic conventions (`gen_ai.*`), so
 * telemetry produced with this kit can be correlated with — and eventually
 * migrated to — a full OTel setup without renaming anything.
 */

import type { Span, SpanAttributeValue, Tracer } from './trace.js'

/** The LLM operations this kit knows how to instrument. */
export type LlmOperation = 'chat' | 'completion' | 'embedding' | 'tool_call'

/** Options for {@link startLlmCallSpan}. */
export interface LlmCallOptions {
  /** Model identifier as reported by the provider, e.g. `example-standard`. */
  model: string
  /** Operation kind; becomes `gen_ai.operation.name` and the span name. */
  operation: LlmOperation
  /**
   * Additional request attributes (`gen_ai.request.max_tokens`,
   * `gen_ai.request.temperature`, …). Merged underneath the semantic
   * attributes, so `gen_ai.operation.name` and `gen_ai.request.model` always
   * reflect the arguments.
   */
  attributes?: Record<string, SpanAttributeValue>
  /** Parent span, e.g. an enclosing request span. */
  parent?: Span
}

/**
 * Starts a span for one LLM call: named `{operation} {model}` (OTel GenAI
 * convention), carrying `gen_ai.operation.name` and `gen_ai.request.model`
 * plus any additional `gen_ai.request.*` attributes supplied by the caller.
 */
export function startLlmCallSpan(tracer: Tracer, opts: LlmCallOptions): Span {
  const attributes: Record<string, SpanAttributeValue> = {
    ...opts.attributes,
    'gen_ai.operation.name': opts.operation,
    'gen_ai.request.model': opts.model,
  }
  return tracer.startSpan(`${opts.operation} ${opts.model}`, {
    attributes,
    parent: opts.parent,
  })
}

/** Token usage reported by the provider for one call. */
export interface LlmUsage {
  inputTokens: number
  outputTokens: number
  /** Provider stop reason, e.g. `stop`, `length`, `tool_calls`. */
  finishReason?: string
}

/**
 * Records token usage on a span: `gen_ai.usage.input_tokens`,
 * `gen_ai.usage.output_tokens`, and — when present —
 * `gen_ai.response.finish_reason`.
 */
export function setLlmUsage(span: Span, usage: LlmUsage): Span {
  span.set('gen_ai.usage.input_tokens', usage.inputTokens)
  span.set('gen_ai.usage.output_tokens', usage.outputTokens)
  if (usage.finishReason !== undefined) {
    span.set('gen_ai.response.finish_reason', usage.finishReason)
  }
  return span
}

/**
 * Heuristic token estimate: `ceil(characters / 4)` for the input text.
 *
 * This is a documented rule of thumb, not a tokenizer: ~4 characters per
 * token is the long-run average for English prose on common BPE vocabularies.
 * English text can deviate ±25% per message and non-Latin scripts deviate
 * much more; use it for dashboards and anomaly detection, and use provider
 * `usage` fields (`setLlmUsage`) whenever they are available.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** A streaming chunk: either raw text or an object with an optional `text`. */
export type StreamChunk = string | { text?: string }

/**
 * Wraps a streaming LLM source with span instrumentation while passing every
 * chunk through untouched.
 *
 * Records:
 * - `gen_ai.time_to_first_token_ms` — wall-clock ms from generator start to
 *   the first yielded chunk (TTFT)
 * - `gen_ai.stream.chunks` — number of chunks yielded
 * - `gen_ai.response.estimated_tokens` — `ceil(totalCharacters / 4)` across
 *   all yielded text (see {@link estimateTokens})
 * - events `gen_ai.stream.first_chunk` and `gen_ai.stream.completed`
 *
 * On normal completion the span is set to `ok` and ended. If the source
 * throws, the exception is recorded on the span and rethrown to the consumer.
 * If the consumer breaks out of the loop early, the span is ended (status
 * stays `unset` — an aborted stream is neither success nor failure).
 */
export async function* trackStream(
  span: Span,
  source: AsyncIterable<StreamChunk>
): AsyncGenerator<StreamChunk> {
  const startedAt = Date.now()
  let chunkCount = 0
  let totalChars = 0
  let sawFirstChunk = false
  try {
    for await (const chunk of source) {
      if (!sawFirstChunk) {
        sawFirstChunk = true
        span.set('gen_ai.time_to_first_token_ms', Date.now() - startedAt)
        span.addEvent('gen_ai.stream.first_chunk')
      }
      chunkCount += 1
      const text = typeof chunk === 'string' ? chunk : chunk.text
      if (text !== undefined) totalChars += text.length
      yield chunk
    }
    span.set('gen_ai.stream.chunks', chunkCount)
    span.set('gen_ai.response.estimated_tokens', Math.ceil(totalChars / 4))
    span.addEvent('gen_ai.stream.completed')
    span.setStatus('ok')
  } catch (err) {
    span.recordException(err)
    throw err
  } finally {
    span.end()
  }
}
