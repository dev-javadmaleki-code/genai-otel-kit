import { describe, expect, it } from 'vitest'
import { Counter, GENAI_METRIC_NAMES, GenAIMetrics, Histogram, Meter } from '../../src/metrics.js'

describe('Histogram', () => {
  it('returns all-zero snapshots when empty (NaN-safe)', () => {
    const snapshot = new Histogram().snapshot()
    expect(snapshot).toEqual({
      count: 0,
      sum: 0,
      min: 0,
      max: 0,
      mean: 0,
      p50: 0,
      p95: 0,
      p99: 0,
    })
  })

  it('reports a single observation everywhere', () => {
    const histogram = new Histogram()
    histogram.observe(7)
    const snapshot = histogram.snapshot()
    expect(snapshot).toEqual({
      count: 1,
      sum: 7,
      min: 7,
      max: 7,
      mean: 7,
      p50: 7,
      p95: 7,
      p99: 7,
    })
  })

  it('computes hand-verified nearest-rank percentiles for [10,20,30,40,50]', () => {
    const histogram = new Histogram()
    for (const v of [10, 20, 30, 40, 50]) histogram.observe(v)
    expect(histogram.snapshot()).toEqual({
      count: 5,
      sum: 150,
      min: 10,
      max: 50,
      mean: 30,
      p50: 30, // ceil(0.5 * 5) = 3rd value
      p95: 50, // ceil(0.95 * 5) = 5th value
      p99: 50, // ceil(0.99 * 5) = 5th value
    })
  })

  it('computes hand-verified nearest-rank percentiles for 1..10', () => {
    const histogram = new Histogram()
    for (let i = 1; i <= 10; i++) histogram.observe(i)
    const snapshot = histogram.snapshot()
    expect(snapshot.p50).toBe(5) // ceil(5.0) = 5th value
    expect(snapshot.p95).toBe(10) // ceil(9.5) = 10th value
    expect(snapshot.p99).toBe(10) // ceil(9.9) = 10th value
    expect(snapshot.mean).toBe(5.5)
    expect(snapshot.sum).toBe(55)
  })

  it('sorts a copy, so observation order does not affect percentiles', () => {
    const histogram = new Histogram()
    for (const v of [50, 10, 40, 20, 30]) histogram.observe(v)
    expect(histogram.snapshot()).toMatchObject({ p50: 30, p95: 50, p99: 50, min: 10, max: 50 })
  })

  it('snapshots do not share state with later observations', () => {
    const histogram = new Histogram()
    histogram.observe(1)
    const first = histogram.snapshot()
    histogram.observe(100)
    expect(first.count).toBe(1)
    expect(histogram.snapshot().count).toBe(2)
  })

  it('tracks count and sum', () => {
    const histogram = new Histogram()
    histogram.observe(2)
    histogram.observe(3)
    histogram.observe(5)
    expect(histogram.count).toBe(3)
    expect(histogram.snapshot().sum).toBe(10)
  })
})

describe('Counter', () => {
  it('increments by one by default', () => {
    const counter = new Counter()
    counter.inc()
    counter.inc()
    expect(counter.value).toBe(2)
  })

  it('increments by an explicit amount, including bulk token counts', () => {
    const counter = new Counter()
    counter.inc(10)
    counter.inc(5)
    expect(counter.value).toBe(15)
  })
})

describe('Meter', () => {
  it('returns the same instrument for the same name', () => {
    const meter = new Meter()
    const histogramA = meter.histogram('latency')
    const histogramB = meter.histogram('latency')
    expect(histogramA).toBe(histogramB)
    const counterA = meter.counter('requests')
    const counterB = meter.counter('requests')
    expect(counterA).toBe(counterB)
  })

  it('keeps instruments independent per name', () => {
    const meter = new Meter()
    meter.histogram('a').observe(1)
    meter.histogram('b').observe(2)
    expect(meter.histogram('a').snapshot().sum).toBe(1)
    expect(meter.histogram('b').snapshot().sum).toBe(2)
  })

  it('snapshots every registered instrument', () => {
    const meter = new Meter()
    meter.histogram('latency').observe(5)
    meter.counter('requests').inc(3)
    expect(meter.snapshot()).toEqual({
      histograms: { latency: expect.objectContaining({ count: 1, sum: 5 }) },
      counters: { requests: 3 },
    })
  })

  it('snapshot of an empty meter is empty', () => {
    expect(new Meter().snapshot()).toEqual({ histograms: {}, counters: {} })
  })
})

describe('GenAIMetrics', () => {
  it('aggregates TTFT, latency and tokens', () => {
    const metrics = new GenAIMetrics()
    metrics.recordTTFT(120)
    metrics.recordTTFT(180)
    metrics.recordLatency(2000)
    metrics.recordTokens(1000, 500)
    metrics.recordTokens(300, 700)
    const snapshot = metrics.snapshot()
    expect(snapshot.ttft.count).toBe(2)
    expect(snapshot.ttft.min).toBe(120)
    expect(snapshot.ttft.max).toBe(180)
    expect(snapshot.latency.count).toBe(1)
    expect(snapshot.latency.mean).toBe(2000)
    expect(snapshot.tokensIn).toBe(1300)
    expect(snapshot.tokensOut).toBe(1200)
  })

  it('snapshots zeroed instruments before anything is recorded', () => {
    const snapshot = new GenAIMetrics().snapshot()
    expect(snapshot.ttft.count).toBe(0)
    expect(snapshot.latency.count).toBe(0)
    expect(snapshot.tokensIn).toBe(0)
    expect(snapshot.tokensOut).toBe(0)
  })

  it('registers instruments under the documented gen_ai names', () => {
    const meter = new Meter()
    new GenAIMetrics(meter)
    expect([...meter.histograms.keys()]).toEqual([
      GENAI_METRIC_NAMES.ttft,
      GENAI_METRIC_NAMES.latency,
    ])
    expect([...meter.counters.keys()]).toEqual([
      GENAI_METRIC_NAMES.tokensInput,
      GENAI_METRIC_NAMES.tokensOutput,
    ])
  })

  it('exposes its meter so other instruments can share the registry', () => {
    const meter = new Meter()
    const metrics = new GenAIMetrics(meter)
    meter.counter('http_requests').inc()
    metrics.recordTokens(10, 10)
    const snapshot = meter.snapshot()
    expect(snapshot.counters[GENAI_METRIC_NAMES.tokensInput]).toBe(10)
    expect(snapshot.counters.http_requests).toBe(1)
  })

  it('two GenAIMetrics instances sharing a meter aggregate together', () => {
    const meter = new Meter()
    const first = new GenAIMetrics(meter)
    const second = new GenAIMetrics(meter)
    first.recordTokens(10, 0)
    second.recordTokens(15, 0)
    expect(first.snapshot().tokensIn).toBe(25)
    expect(second.snapshot().tokensIn).toBe(25)
  })
})
