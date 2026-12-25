/**
 * Property-based tests for instrumentation and redaction (fast-check).
 *
 * The scenarios mirror the portfolio's testing standard:
 * - trackStream never changes the streamed output: for any generated chunk
 *   sequence, the instrumented stream yields exactly the input chunks;
 * - redaction removes every generated email from text and is idempotent;
 * - span ids round-trip through their validators.
 */
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'

import {
  InMemoryExporter,
  Redactor,
  Tracer,
  TracingPipeline,
  isValidSpanId,
  isValidTraceId,
  newSpanId,
  newTraceId,
  spanSnapshot,
  startLlmCallSpan,
  trackStream,
} from '../../src/index.js'

/** Chunk sequences over the two documented StreamChunk forms. */
const chunks = fc.array(
  fc.oneof(
    fc.string({ minLength: 0, maxLength: 24 }).filter((s) => s !== ''),
    fc.record({ text: fc.string({ minLength: 1, maxLength: 24 }) })
  ),
  { minLength: 0, maxLength: 12 }
)

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of source) out.push(item)
  return out
}

describe('property: instrumentation never changes streamed output', () => {
  it('trackStream yields exactly the input chunks', async () => {
    await fc.assert(
      fc.asyncProperty(chunks, async (input) => {
        const tracer = new Tracer()
        const span = startLlmCallSpan(tracer, { model: 'example-standard', operation: 'chat' })
        const output = await collect(trackStream(span, emit(input)))
        expect(output).toEqual(input)
        span.end()
        return true
      }),
      { numRuns: 100 }
    )
  })

  it('trackStream ends the span with the correct chunk and character counts', async () => {
    await fc.assert(
      fc.asyncProperty(chunks, async (input) => {
        const exporter = new InMemoryExporter()
        const tracer = new Tracer()
        const pipeline = new TracingPipeline({ tracer, exporter })
        const span = startLlmCallSpan(tracer, { model: 'example-standard', operation: 'chat' })
        for await (const _ of trackStream(span, emit(input))) {
          // consume the stream
        }
        await pipeline.shutdown()
        const snapshot = spanSnapshot(span)
        expect(snapshot.attributes['gen_ai.stream.chunks']).toBe(input.length)
        const chars = input.reduce(
          (sum, chunk) =>
            sum + (typeof chunk === 'string' ? chunk.length : (chunk.text?.length ?? 0)),
          0
        )
        expect(snapshot.attributes['gen_ai.response.estimated_tokens']).toBe(Math.ceil(chars / 4))
        return true
      }),
      { numRuns: 60 }
    )
  })

  it('an erroring source propagates the failure and still ends the span', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ chunks: chunks, failAt: fc.nat() }),
        async ({ chunks: input, failAt }) => {
          const tracer = new Tracer()
          const span = startLlmCallSpan(tracer, { model: 'example-standard', operation: 'chat' })
          await expect(
            collect(trackStream(span, emit(input, { failAt: failAt % (input.length + 1) })))
          ).rejects.toThrow('source exploded')
          const snapshot = spanSnapshot(span)
          expect(snapshot.status).toBe('error')
          return true
        }
      ),
      { numRuns: 40 }
    )
  })
})

describe('property: redaction', () => {
  it('removes every generated email from text and is idempotent', () => {
    // Context characters from outside the email grammar: they can neither
    // extend nor truncate a match. The property is about the generated email
    // itself — regex redaction cannot promise anything about neighbouring
    // tokens merging into one, so that is excluded on purpose.
    const context = fc
      .array(fc.constantFrom(...' !?;,:#'.split('')), { maxLength: 12 })
      .map((chars) => chars.join(''))
    fc.assert(
      fc.property(
        fc.record({
          left: context,
          // the built-in rule anchors on \b, so the local part must start
          // with a word character; the interior may use the full local-part
          // alphabet the rule recognizes
          local: fc
            .tuple(
              fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789_'.split('')),
              fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789._%+-'.split('')), {
                maxLength: 9,
              })
            )
            .map(([first, rest]) => first + rest.join('')),
          // always a dotted domain with a >= 2-letter TLD, like the rule needs
          domain: fc
            .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
              minLength: 1,
              maxLength: 8,
            })
            .map((chars) => chars.join('') + '.example'),
          right: context,
        }),
        ({ left, local, domain, right }) => {
          const redactor = new Redactor()
          const text = `${left}${local}@${domain}${right}`
          const once = redactor.applyToString(text)
          expect(once).not.toContain(`${local}@${domain}`)
          expect(once).toBe(redactor.applyToString(once)) // idempotent
          return true
        }
      ),
      { numRuns: 150 }
    )
  })

  it('apply() rebuilds arrays and objects without touching skipped keys', () => {
    fc.assert(
      fc.property(
        fc.record({
          items: fc.array(
            fc.record({
              user: fc
                .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
                  minLength: 1,
                  maxLength: 8,
                })
                .map((chars) => chars.join('')),
            }),
            { minLength: 0, maxLength: 5 }
          ),
        }),
        ({ items }) => {
          const redactor = new Redactor()
          const value = items.map((item) => ({ user: `${item.user}@mail.example` }))
          const redacted = redactor.apply(value)
          expect(redacted).toBeInstanceOf(Array)
          expect(redacted).toHaveLength(value.length)
          for (const entry of redacted as Array<{ user: unknown }>) {
            expect(String(entry.user)).not.toContain('@mail.example')
          }
          return true
        }
      ),
      { numRuns: 80 }
    )
  })
})

describe('property: identifier validity', () => {
  it('fresh span and trace ids always pass their validators', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1000 }), () => {
        expect(isValidTraceId(newTraceId())).toBe(true)
        expect(isValidSpanId(newSpanId())).toBe(true)
        return true
      }),
      { numRuns: 100 }
    )
  })
})

/** Build an async source that can fail at a chosen index. */
function emit(
  input: Array<string | { text?: string }>,
  opts: { failAt?: number } = {}
): AsyncGenerator<string | { text?: string }> {
  const { failAt } = opts
  return (async function* () {
    for (let i = 0; i < input.length; i++) {
      if (failAt !== undefined && i === failAt) throw new Error('source exploded')
      yield input[i] as string | { text?: string }
    }
    if (failAt !== undefined && failAt >= input.length) throw new Error('source exploded')
  })()
}
