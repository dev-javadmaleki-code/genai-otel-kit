/**
 * Optional LangChain.js adapters: `instrumentChatModel` and
 * `instrumentEmbeddings`.
 *
 * Wrap any LangChain model or embeddings so every call produces
 * `gen_ai.*`-convention spans through this kit's tracer — while the wrapped
 * object's behavior (results, streaming chunks, errors) is passed through
 * untouched.
 *
 * This subpath is optional: `@langchain/core` is a peer dependency, marked
 * optional in `peerDependenciesMeta`. Import it explicitly:
 *
 * ```ts
 * import { Tracer, InMemoryExporter, TracingPipeline } from 'genai-otel-kit'
 * import { instrumentChatModel } from 'genai-otel-kit/langchain'
 *
 * const tracer = new Tracer()
 * const pipeline = new TracingPipeline({ tracer, exporter: new InMemoryExporter() })
 * const traced = instrumentChatModel(model, { tracer, model: 'example-standard' })
 * ```
 *
 * @module
 */
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { AIMessageChunk } from '@langchain/core/messages'
import type { Embeddings } from '@langchain/core/embeddings'

import { setLlmUsage, startLlmCallSpan, type SpanAttributeValue, type Tracer } from '../index.js'

/** Options for {@link instrumentChatModel}. */
export interface InstrumentModelOptions {
  /** The tracer receiving the spans. */
  tracer: Tracer
  /** Model identifier recorded as `gen_ai.request.model`. */
  model: string
  /** Extra `gen_ai.request.*` attributes merged under the semantic ones. */
  attributes?: Record<string, SpanAttributeValue>
  /** Span recorded for the wrapped calls; defaults to `'chat'`. */
  operation?: 'chat' | 'completion'
}

/** Extract the text of an AIMessage/AIMessageChunk (string or blocks). */
function messageText(message: { content: unknown }): string {
  const { content } = message
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') parts.push(block)
    else if (
      typeof block === 'object' &&
      block !== null &&
      'text' in block &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      parts.push((block as { text: string }).text)
    }
  }
  return parts.join('')
}

/** Read provider usage from LangChain's response metadata, if present. */
function usageFromMetadata(metadata: Record<string, unknown> | undefined) {
  const usage = metadata?.token_usage as
    { prompt_tokens?: unknown; completion_tokens?: unknown } | undefined
  if (usage === undefined) return undefined
  const inputTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined
  const outputTokens =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  }
}

/**
 * Wrap a LangChain chat model so every `invoke`/`stream` call is traced with
 * `gen_ai.*` attributes (model, TTFT, token usage when the provider
 * reports it) while results and errors pass through unchanged.
 */
export function instrumentChatModel<M extends BaseChatModel>(
  model: M,
  options: InstrumentModelOptions
): M {
  const { tracer, model: modelId, operation = 'chat', attributes } = options
  const requestAttributes = attributes ?? {}
  return new Proxy(model, {
    get(target, prop: keyof M & string, receiver) {
      if (prop === 'invoke') {
        return async (...args: Parameters<typeof target.invoke>) => {
          const span = startLlmCallSpan(tracer, {
            model: modelId,
            operation,
            attributes: requestAttributes,
          })
          try {
            const response = await target.invoke(...args)
            const usage = usageFromMetadata(
              (response as { response_metadata?: Record<string, unknown> }).response_metadata
            )
            if (usage !== undefined)
              setLlmUsage(span, usage as { inputTokens: number; outputTokens: number })
            span.end()
            return response
          } catch (error) {
            span.setStatus('error', error instanceof Error ? error.message : String(error))
            span.end()
            throw error
          }
        }
      }
      if (prop === 'stream') {
        return async (...args: Parameters<typeof target.stream>) => {
          // BaseChatModel#stream resolves to an async iterable of chunks
          const source = await target.stream(...args)
          const span = startLlmCallSpan(tracer, {
            model: modelId,
            operation,
            attributes: requestAttributes,
          })
          async function* traced(): AsyncGenerator<AIMessageChunk> {
            const startedAt = Date.now()
            let sawFirstChunk = false
            let chunkCount = 0
            try {
              for await (const chunk of source) {
                if (!sawFirstChunk) {
                  sawFirstChunk = true
                  span.set('gen_ai.time_to_first_token_ms', Date.now() - startedAt)
                }
                chunkCount++
                span.set('gen_ai.streaming.chunk_count', chunkCount)
                yield chunk
              }
              span.end()
            } catch (error) {
              span.setStatus('error', error instanceof Error ? error.message : String(error))
              span.end()
              throw error
            }
          }
          return traced()
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** Options for {@link instrumentEmbeddings}. */
export interface InstrumentEmbeddingsOptions {
  /** The tracer receiving the spans. */
  tracer: Tracer
  /** Model identifier recorded as `gen_ai.request.model`. */
  model: string
  /** Extra `gen_ai.request.*` attributes merged under the semantic ones. */
  attributes?: Record<string, SpanAttributeValue>
}

/**
 * Wrap LangChain embeddings so `embedDocuments` and `embedQuery` are traced
 * with `gen_ai.*` attributes (batch size, vector dimensions, durations)
 * while the vectors pass through unchanged.
 */
export function instrumentEmbeddings<E extends Embeddings>(
  embeddings: E,
  options: InstrumentEmbeddingsOptions
): E {
  const { tracer, model: modelId, attributes } = options
  const requestAttributes = attributes ?? {}
  return new Proxy(embeddings, {
    get(target, prop: keyof E & string, receiver) {
      if (prop === 'embedDocuments' || prop === 'embedQuery') {
        return async (...args: unknown[]) => {
          const span = startLlmCallSpan(tracer, {
            model: modelId,
            operation: 'embedding',
            attributes: requestAttributes,
          })
          span.set(
            'gen_ai.batch_size',
            prop === 'embedDocuments' ? String((args[0] as unknown[])?.length ?? 1) : '1'
          )
          try {
            const result = (await (target[prop] as (...a: unknown[]) => Promise<unknown>)(
              ...args
            )) as Array<Array<number>> | Array<number>
            const vectors = Array.isArray(result) && Array.isArray(result[0]) ? result : [result]
            const first = (vectors[0] as Array<number> | undefined) ?? []
            span.set('gen_ai.embedding.dimensions', first.length)
            span.end()
            return result
          } catch (error) {
            span.setStatus('error', error instanceof Error ? error.message : String(error))
            span.end()
            throw error
          }
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export { messageText }
