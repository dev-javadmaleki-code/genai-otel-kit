/**
 * LangChain adapter tests. `@langchain/core` is installed as a dev
 * dependency (and an optional peer dependency for consumers); these tests
 * wrap a deterministic fake model/embeddings with the real instrumentation
 * and the real tracing pipeline (in-memory exporter + redaction).
 */
import { describe, expect, it } from 'vitest'
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages'
import {
  BaseChatModel,
  type BaseChatModelCallOptions,
} from '@langchain/core/language_models/chat_models'
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs'
import { FakeEmbeddings } from '@langchain/core/utils/testing'
import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager'

import { InMemoryExporter, Redactor, Tracer, TracingPipeline } from '../../src/index.js'
import { instrumentChatModel, instrumentEmbeddings } from '../../src/langchain/index.js'

class FakeModel extends BaseChatModel {
  constructor() {
    super({})
  }

  _llmType(): string {
    return 'fake'
  }

  async _generate(
    _messages: BaseMessage[],
    _options: BaseChatModelCallOptions,
    _runManager?: CallbackManagerForLLMRun
  ): Promise<ChatResult> {
    return {
      generations: [
        {
          message: new AIMessage({
            content: 'the answer',
            response_metadata: {
              token_usage: { prompt_tokens: 12, completion_tokens: 34 },
            },
          }),
          text: 'the answer',
        },
      ],
    }
  }

  override async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    yield new ChatGenerationChunk({ message: new AIMessageChunk({ content: 'he' }), text: 'he' })
    yield new ChatGenerationChunk({
      message: new AIMessageChunk({ content: 'llo' }),
      text: 'llo',
    })
  }
}

class ExplodingModel extends BaseChatModel {
  constructor() {
    super({})
  }

  override _llmType(): string {
    return 'exploding'
  }

  async _generate(): Promise<ChatResult> {
    throw new Error('provider exploded')
  }
}

function tracedFixture() {
  const tracer = new Tracer()
  const exporter = new InMemoryExporter()
  const pipeline = new TracingPipeline({ tracer, exporter, redactor: new Redactor() })
  return { tracer, exporter, pipeline }
}

describe('instrumentChatModel (LangChain adapter)', () => {
  it('traces invoke with gen_ai attributes and provider usage', async () => {
    const { tracer, exporter, pipeline } = tracedFixture()
    const model = instrumentChatModel(new FakeModel(), {
      tracer,
      model: 'example-standard',
      attributes: { temperature: 0.2 },
    })
    const response = await model.invoke('hello')
    // pass-through: behavior unchanged
    expect(response.content).toBe('the answer')
    await pipeline.shutdown()
    const span = exporter.spans[0]
    expect(span).toBeDefined()
    expect(span?.attributes['gen_ai.operation.name']).toBe('chat')
    expect(span?.attributes['gen_ai.request.model']).toBe('example-standard')
    expect(span?.attributes['gen_ai.usage.input_tokens']).toBe(12)
    expect(span?.attributes['gen_ai.usage.output_tokens']).toBe(34)
  })

  it('traces stream with TTFT and chunk counts, chunks pass through', async () => {
    const { tracer, exporter, pipeline } = tracedFixture()
    const model = instrumentChatModel(new FakeModel(), { tracer, model: 'example-standard' })
    const collected: string[] = []
    for await (const chunk of await model.stream('hello')) {
      collected.push(String(chunk.content))
    }
    expect(collected).toEqual(['he', 'llo'])
    await pipeline.shutdown()
    const span = exporter.spans[0]
    expect(span).toBeDefined()
    expect(span?.attributes['gen_ai.time_to_first_token_ms']).toBeDefined()
    expect(span?.attributes['gen_ai.streaming.chunk_count']).toBe(2)
  })

  it('traces failures with error status and rethrows unchanged', async () => {
    const { tracer, exporter, pipeline } = tracedFixture()
    const model = instrumentChatModel(new ExplodingModel(), { tracer, model: 'bad-model' })
    await expect(model.invoke('hello')).rejects.toThrow('provider exploded')
    await pipeline.shutdown()
    const span = exporter.spans[0]
    expect(span?.status).toBe('error')
    expect(span?.statusMessage).toContain('provider exploded')
  })

  it('the wrapped object still satisfies BaseChatModel and keeps other methods', async () => {
    const { tracer } = tracedFixture()
    const model = instrumentChatModel(new FakeModel(), { tracer, model: 'example-standard' })
    expect(model).toBeInstanceOf(BaseChatModel)
    expect(model._llmType()).toBe('fake')
  })

  it('exported attributes run through the pipeline redactor', async () => {
    const { tracer, exporter, pipeline } = tracedFixture()
    const model = instrumentChatModel(new FakeModel(), {
      tracer,
      model: 'example-standard',
      attributes: { 'gen_ai.request.note': 'contact ops at ops@example.com for details' },
    })
    await model.invoke('hello')
    await pipeline.shutdown()
    const span = exporter.spans[0]
    expect(String(span?.attributes['gen_ai.request.note'])).toBe(
      'contact ops at [email] for details'
    )
  })
})

describe('instrumentEmbeddings (LangChain adapter)', () => {
  it('traces embedDocuments with batch size and dimensions, vectors unchanged', async () => {
    const { tracer, exporter, pipeline } = tracedFixture()
    const embeddings = instrumentEmbeddings(new FakeEmbeddings(), {
      tracer,
      model: 'example-embedding',
    })
    const vectors = await embeddings.embedDocuments(['one', 'two', 'three'])
    expect(vectors).toHaveLength(3)
    expect(vectors[0]).toEqual([0.1, 0.2, 0.3, 0.4]) // FakeEmbeddings fixture values
    await pipeline.shutdown()
    const span = exporter.spans[0]
    expect(span?.attributes['gen_ai.operation.name']).toBe('embedding')
    expect(span?.attributes['gen_ai.batch_size']).toBe('3')
    expect(span?.attributes['gen_ai.embedding.dimensions']).toBe(4)
  })

  it('traces embedQuery (batch size 1) and keeps the vector', async () => {
    const { tracer, exporter, pipeline } = tracedFixture()
    const embeddings = instrumentEmbeddings(new FakeEmbeddings(), {
      tracer,
      model: 'example-embedding',
    })
    const vector = await embeddings.embedQuery('anything')
    expect(vector).toEqual([0.1, 0.2, 0.3, 0.4])
    await pipeline.shutdown()
    const span = exporter.spans[0]
    expect(span?.attributes['gen_ai.batch_size']).toBe('1')
    expect(span?.attributes['gen_ai.embedding.dimensions']).toBe(4)
  })
})
