import { describe, expect, it, vi } from 'vitest'
import { Span, Tracer, spanSnapshot } from '../../src/trace.js'
import { newSpanId } from '../../src/ids.js'

/** Clock fixture: strictly increasing by `step` per call, from `origin`. */
function tickingClock(origin = 1000, step = 10) {
  let t = origin - step
  return () => {
    t += step
    return t
  }
}

describe('Tracer#startSpan basics', () => {
  it('creates a root span with valid ids and no parent', () => {
    const tracer = new Tracer()
    const span = tracer.startSpan('root work')
    expect(span.parentId).toBeUndefined()
    expect(span.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(span.spanId).toMatch(/^[0-9a-f]{16}$/)
    expect(span.name).toBe('root work')
    expect(span.isRecording).toBe(true)
    expect(span.status).toBe('unset')
    expect(span.events).toEqual([])
    expect(span.attributes).toEqual({})
  })

  it('gives each root span a fresh trace id', () => {
    const tracer = new Tracer()
    const a = tracer.startSpan('a')
    const b = tracer.startSpan('b')
    expect(a.traceId).not.toBe(b.traceId)
  })

  it('copies initial attributes', () => {
    const attrs = { 'http.method': 'POST', ok: true, retries: 2 }
    const span = new Tracer().startSpan('s', { attributes: attrs })
    expect(span.attributes).toEqual(attrs)
    expect(span.attributes).not.toBe(attrs)
  })

  it('uses the injected clock for startedAt', () => {
    const clock = tickingClock(1234, 7)
    const tracer = new Tracer({ clock })
    expect(tracer.startSpan('s').startedAt).toBe(1234)
  })

  it('exposes its clock', () => {
    const clock = tickingClock()
    expect(new Tracer({ clock }).clock).toBe(clock)
  })
})

describe('parent/child linking', () => {
  it('child spans share the parent trace id and get a fresh span id', () => {
    const tracer = new Tracer()
    const parent = tracer.startSpan('parent')
    const child = tracer.startSpan('child', { parent })
    expect(child.traceId).toBe(parent.traceId)
    expect(child.spanId).not.toBe(parent.spanId)
    expect(child.parentId).toBe(parent.spanId)
  })

  it('root: true starts a fresh trace and drops the provided parent', () => {
    const tracer = new Tracer()
    const parent = tracer.startSpan('parent')
    const restarted = tracer.startSpan('fresh', { parent, root: true })
    expect(restarted.traceId).not.toBe(parent.traceId)
    expect(restarted.parentId).toBeUndefined()
  })

  it('sharedTraceId: true reuses one trace id across root spans', () => {
    const tracer = new Tracer({ sharedTraceId: true })
    const a = tracer.startSpan('a')
    const b = tracer.startSpan('b')
    expect(a.traceId).toBe(b.traceId)
    const child = tracer.startSpan('c', { parent: b })
    expect(child.traceId).toBe(a.traceId)
    expect(child.parentId).toBe(b.spanId)
  })

  it('sharedTraceId accepts an explicit valid trace id string', () => {
    const traceId = '0123456789abcdef0123456789abcdef'
    const tracer = new Tracer({ sharedTraceId: traceId })
    expect(tracer.startSpan('a').traceId).toBe(traceId)
    expect(tracer.startSpan('b').traceId).toBe(traceId)
  })

  it('sharedTraceId rejects an invalid trace id string', () => {
    expect(() => new Tracer({ sharedTraceId: 'not-a-trace-id' })).toThrow(TypeError)
  })
})

describe('span mutation', () => {
  it('set and setAttributes write attributes', () => {
    const span = new Tracer().startSpan('s')
    span.set('a', 1)
    span.setAttributes({ b: 'two', c: false })
    expect(span.attributes).toEqual({ a: 1, b: 'two', c: false })
  })

  it('addEvent records name, timestamp and attributes in order', () => {
    const clock = tickingClock()
    const span = new Tracer({ clock }).startSpan('s')
    span.addEvent('first')
    span.addEvent('second', { detail: 42 })
    expect(span.events).toHaveLength(2)
    expect(span.events[0]).toEqual({ name: 'first', at: 1010 })
    expect(span.events[1]).toEqual({ name: 'second', at: 1020, attributes: { detail: 42 } })
  })

  it('setStatus records status and optional message', () => {
    const span = new Tracer().startSpan('s')
    span.setStatus('ok')
    expect(span.status).toBe('ok')
    expect(span.statusMessage).toBeUndefined()
    span.setStatus('error', 'boom')
    expect(span.status).toBe('error')
    expect(span.statusMessage).toBe('boom')
  })

  it('recordException captures name + message and sets error status', () => {
    const span = new Tracer().startSpan('s')
    span.recordException(new TypeError('bad input'))
    expect(span.status).toBe('error')
    expect(span.statusMessage).toBe('bad input')
    expect(span.events).toHaveLength(1)
    const event = span.events[0]
    expect(event?.name).toBe('exception')
    expect(event?.attributes).toEqual({
      'exception.type': 'TypeError',
      'exception.message': 'bad input',
    })
  })

  it('recordException handles Error-like objects, strings and primitives', () => {
    const tracer = new Tracer()
    const like = tracer.startSpan('like')
    like.recordException({ name: 'FakeError', message: 'fake' })
    expect(like.statusMessage).toBe('fake')
    expect(like.events[0]?.attributes?.['exception.type']).toBe('FakeError')

    const str = tracer.startSpan('str')
    str.recordException('plain string failure')
    expect(str.events[0]?.attributes).toEqual({
      'exception.type': 'Error',
      'exception.message': 'plain string failure',
    })

    const num = tracer.startSpan('num')
    num.recordException(42)
    expect(num.events[0]?.attributes?.['exception.message']).toBe('42')
  })
})

describe('end semantics', () => {
  it('end returns durationMs from the injected clock and sets endedAt', () => {
    const clock = tickingClock(1000, 10)
    const span = new Tracer({ clock }).startSpan('s')
    const duration = span.end()
    expect(duration).toBe(10)
    expect(span.durationMs).toBe(10)
    expect(span.endedAt).toBe(1010)
  })

  it('double end is a no-op returning 0', () => {
    const clock = tickingClock()
    const span = new Tracer({ clock }).startSpan('s')
    expect(span.end()).toBe(10)
    expect(span.end()).toBe(0)
    expect(span.durationMs).toBe(10)
    expect(span.endedAt).toBe(1010)
  })

  it('end(attrs) applies final attributes', () => {
    const span = new Tracer().startSpan('s')
    span.end({ 'final.answer': 'ok' })
    expect(span.attributes['final.answer']).toBe('ok')
  })

  it('mutations after end are no-ops', () => {
    const span = new Tracer().startSpan('s')
    span.set('before', 1)
    span.end()
    span.set('after', 2)
    span.addEvent('late')
    span.setStatus('ok', 'late')
    expect(span.attributes).toEqual({ before: 1 })
    expect(span.events).toHaveLength(0)
    expect(span.status).toBe('unset')
  })

  it('end fires the tracer onFinish hook exactly once', () => {
    const tracer = new Tracer()
    const hook = vi.fn()
    tracer.onFinish(hook)
    const span = tracer.startSpan('s')
    span.end()
    span.end()
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith(span)
  })
})

describe('sampling', () => {
  it('sampler returning false creates a non-recording span', () => {
    const tracer = new Tracer({ sampler: () => false })
    const span = tracer.startSpan('noisy')
    expect(span.isRecording).toBe(false)
  })

  it('non-recording spans keep the API but every mutation is a no-op', () => {
    const tracer = new Tracer({ sampler: () => false })
    const span = tracer.startSpan('s', { attributes: { initial: 1 } })
    span.set('a', 1)
    span.setAttributes({ b: 2 })
    span.addEvent('e')
    span.setStatus('error', 'nope')
    span.recordException(new Error('x'))
    expect(span.attributes).toEqual({ initial: 1 })
    expect(span.events).toEqual([])
    expect(span.status).toBe('unset')
    expect(span.end()).toBe(0)
    expect(span.endedAt).toBeUndefined()
    expect(span.durationMs).toBeUndefined()
  })

  it('non-recording spans never notify onFinish hooks', () => {
    const tracer = new Tracer({ sampler: () => false })
    const hook = vi.fn()
    tracer.onFinish(hook)
    tracer.startSpan('s').end()
    expect(hook).not.toHaveBeenCalled()
  })

  it('the sampler is called with the span name and can filter selectively', () => {
    const sampler = vi.fn((name: string) => name !== 'healthcheck')
    const tracer = new Tracer({ sampler })
    const health = tracer.startSpan('healthcheck')
    const work = tracer.startSpan('chat example-standard')
    expect(sampler).toHaveBeenCalledWith('healthcheck')
    expect(sampler).toHaveBeenCalledWith('chat example-standard')
    expect(health.isRecording).toBe(false)
    expect(work.isRecording).toBe(true)
  })

  it('end() on a recording span still works when a sampler exists', () => {
    const tracer = new Tracer({ sampler: () => true })
    const span = tracer.startSpan('s')
    expect(span.end()).toBeGreaterThanOrEqual(0)
    expect(span.endedAt).not.toBeUndefined()
  })
})

describe('onFinish hooks', () => {
  it('supports multiple hooks and unregistration', () => {
    const tracer = new Tracer()
    const first = vi.fn()
    const second = vi.fn()
    const unregister = tracer.onFinish(first)
    tracer.onFinish(second)
    const span = tracer.startSpan('s')
    unregister()
    span.end()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('swallows hook errors so span lifecycle never breaks', () => {
    const tracer = new Tracer()
    tracer.onFinish(() => {
      throw new Error('hook exploded')
    })
    const span = tracer.startSpan('s')
    expect(() => span.end()).not.toThrow()
    expect(span.endedAt).not.toBeUndefined()
  })

  it('does not replay spans ended before hook registration', () => {
    const tracer = new Tracer()
    const span = tracer.startSpan('s')
    span.end()
    const hook = vi.fn()
    tracer.onFinish(hook)
    expect(hook).not.toHaveBeenCalled()
  })
})

describe('spanSnapshot', () => {
  it('copies identity, timing, status and attributes of a finished span', () => {
    const clock = tickingClock()
    const span = new Tracer({ clock }).startSpan('work', {
      attributes: { a: 1, trace: 'yes' },
    })
    span.addEvent('step', { detail: 'x' })
    span.setStatus('ok', 'done')
    span.end()
    const snap = spanSnapshot(span)
    expect(snap).not.toBe(span)
    expect(snap.traceId).toBe(span.traceId)
    expect(snap.spanId).toBe(span.spanId)
    expect(snap.name).toBe(span.name)
    expect(snap.startedAt).toBe(span.startedAt)
    expect(snap.endedAt).toBe(span.endedAt)
    expect(snap.durationMs).toBe(span.durationMs)
    expect(snap.status).toBe('ok')
    expect(snap.statusMessage).toBe('done')
    expect(snap.attributes).toEqual(span.attributes)
    expect(snap.events).toEqual(span.events)
  })

  it('applies the transform to attributes, event attributes and status message', () => {
    const clock = tickingClock()
    const span = new Tracer({ clock }).startSpan('work', {
      attributes: { email: 'user@example.com' },
    })
    span.addEvent('step', { who: 'user@example.com' })
    span.setStatus('error', 'failed for user@example.com')
    span.end()
    // A Redactor-shaped transform: walks objects and redacts strings.
    const redactish = (value: unknown): unknown => {
      if (typeof value === 'string') return value.replace(/user@example\.com/g, '[email]')
      if (Array.isArray(value)) return value.map(redactish)
      if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(
          Object.entries(value).map(([key, child]) => [key, redactish(child)])
        )
      }
      return value
    }
    const snap = spanSnapshot(span, redactish)
    expect(snap.attributes).toEqual({ email: '[email]' })
    expect(snap.events[0]?.attributes).toEqual({ who: '[email]' })
    expect(snap.statusMessage).toBe('failed for [email]')
    expect(span.attributes).toEqual({ email: 'user@example.com' })
    expect(span.statusMessage).toBe('failed for user@example.com')
  })

  it('never mutates the source span and snapshots are frozen in ended state', () => {
    const span = new Tracer().startSpan('s', { attributes: { a: 1 } })
    span.end()
    const snap = spanSnapshot(span)
    expect(snap.end()).toBe(0)
    snap.set('late', 2)
    expect(snap.attributes).toEqual({ a: 1 })
    expect(span.attributes).toEqual({ a: 1 })
  })

  it('supports snapshots of unended and parented spans', () => {
    const tracer = new Tracer()
    const parent = tracer.startSpan('parent')
    const child = tracer.startSpan('child', { parent })
    const snap = spanSnapshot(child)
    expect(snap.parentId).toBe(parent.spanId)
    expect(snap.endedAt).toBeUndefined()
    expect(snap.durationMs).toBeUndefined()
  })

  it('falls back to the original attributes when transform returns a non-object', () => {
    const span = new Tracer().startSpan('s', { attributes: { a: 1 } })
    span.end()
    const snap = spanSnapshot(span, () => 'nonsense')
    expect(snap.attributes).toEqual({ a: 1 })
  })
})

describe('Span direct construction (advanced)', () => {
  it('supports manual construction with onEnd callback', () => {
    const ended: string[] = []
    const span = new Span({
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: newSpanId(),
      name: 'manual',
      clock: () => 42,
      isRecording: true,
      onEnd: (s) => ended.push(s.spanId),
    })
    expect(span.startedAt).toBe(42)
    span.end()
    expect(ended).toEqual([span.spanId])
    expect(span.durationMs).toBe(0)
  })
})
