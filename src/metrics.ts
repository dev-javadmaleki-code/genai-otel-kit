/**
 * In-process metrics: nearest-rank percentile histograms, counters, a small
 * registry (`Meter`), and GenAI-specific aggregations (`GenAIMetrics`).
 *
 * These are pull-based, synchronous, and dependency-free — the right fit for
 * a single Node.js process. When you outgrow one process, forward the
 * snapshots to Prometheus/OpenMetrics exposition or your OTel SDK; the
 * snapshot shapes are chosen to make that a trivial mapping.
 */

/** Snapshot of a histogram's distribution. */
export interface HistogramSnapshot {
  count: number
  sum: number
  min: number
  max: number
  mean: number
  /** 50th percentile (nearest-rank). */
  p50: number
  /** 95th percentile (nearest-rank). */
  p95: number
  /** 99th percentile (nearest-rank). */
  p99: number
}

/**
 * Percentile of an ascending-sorted, non-empty sample using the
 * nearest-rank method: the smallest value whose cumulative share of the
 * sample is at least the quantile (`rank = ceil(quantile * n)`).
 */
function percentile(sorted: number[], quantile: number): number {
  const n = sorted.length
  const rank = Math.min(Math.max(Math.ceil(quantile * n), 1), n)
  return sorted[rank - 1] ?? 0
}

/**
 * Cumulative histogram.
 *
 * Empty histograms are NaN-safe: `snapshot()` returns all-zero fields rather
 * than `NaN`/`Infinity` (documented: `min`, `max`, and `mean` of an empty
 * sample are reported as `0`).
 */
export class Histogram {
  #values: number[] = []
  #sum = 0

  /** Records one observation. Values are stored as given (no clamping). */
  observe(value: number): void {
    this.#values.push(value)
    this.#sum += value
  }

  /** Number of observations recorded so far. */
  get count(): number {
    return this.#values.length
  }

  /**
   * Snapshot of the current sample. Percentiles are computed on a sorted
   * copy; the recorded order is preserved.
   */
  snapshot(): HistogramSnapshot {
    const n = this.#values.length
    if (n === 0) {
      return { count: 0, sum: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0 }
    }
    const sorted = [...this.#values].sort((a, b) => a - b)
    const min = sorted[0] ?? 0
    const max = sorted[n - 1] ?? 0
    return {
      count: n,
      sum: this.#sum,
      min,
      max,
      mean: this.#sum / n,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
    }
  }
}

/** Monotonic counter. */
export class Counter {
  #value = 0

  /** Increments the counter, by `1` when `by` is omitted. */
  inc(by = 1): void {
    this.#value += by
  }

  /** Current value. */
  get value(): number {
    return this.#value
  }
}

/** Point-in-time snapshot of every instrument in a `Meter`. */
export interface MeterSnapshot {
  histograms: Record<string, HistogramSnapshot>
  counters: Record<string, number>
}

/**
 * Registry of named histograms and counters. `histogram(name)` /
 * `counter(name)` are idempotent: the same name always returns the same
 * instrument.
 */
export class Meter {
  readonly histograms = new Map<string, Histogram>()
  readonly counters = new Map<string, Counter>()

  /** Returns (creating if needed) the named histogram. */
  histogram(name: string): Histogram {
    const existing = this.histograms.get(name)
    if (existing !== undefined) return existing
    const created = new Histogram()
    this.histograms.set(name, created)
    return created
  }

  /** Returns (creating if needed) the named counter. */
  counter(name: string): Counter {
    const existing = this.counters.get(name)
    if (existing !== undefined) return existing
    const created = new Counter()
    this.counters.set(name, created)
    return created
  }

  /** Snapshots every instrument currently registered. */
  snapshot(): MeterSnapshot {
    const histograms: Record<string, HistogramSnapshot> = {}
    for (const [name, histogram] of this.histograms) histograms[name] = histogram.snapshot()
    const counters: Record<string, number> = {}
    for (const [name, counter] of this.counters) counters[name] = counter.value
    return { histograms, counters }
  }
}

/** Well-known instrument names used by `GenAIMetrics`. */
export const GENAI_METRIC_NAMES = {
  ttft: 'gen_ai_ttft_ms',
  latency: 'gen_ai_latency_ms',
  tokensInput: 'gen_ai_tokens_input',
  tokensOutput: 'gen_ai_tokens_output',
} as const

/** GenAI metric aggregations: TTFT, latency, and token counts. */
export interface GenAIMetricsSnapshot {
  ttft: HistogramSnapshot
  latency: HistogramSnapshot
  tokensIn: number
  tokensOut: number
}

/**
 * Records GenAI application metrics into a {@link Meter} (a fresh one unless
 * supplied). Feed it from span attributes: TTFT from
 * `gen_ai.time_to_first_token_ms`, total latency from `span.durationMs`, and
 * tokens from `gen_ai.usage.*`.
 */
export class GenAIMetrics {
  readonly #meter: Meter
  readonly #ttft: Histogram
  readonly #latency: Histogram
  readonly #tokensIn: Counter
  readonly #tokensOut: Counter

  constructor(meter: Meter = new Meter()) {
    this.#meter = meter
    this.#ttft = meter.histogram(GENAI_METRIC_NAMES.ttft)
    this.#latency = meter.histogram(GENAI_METRIC_NAMES.latency)
    this.#tokensIn = meter.counter(GENAI_METRIC_NAMES.tokensInput)
    this.#tokensOut = meter.counter(GENAI_METRIC_NAMES.tokensOutput)
  }

  /** The meter backing these metrics (useful for shared registries). */
  get meter(): Meter {
    return this.#meter
  }

  /** Records one time-to-first-token observation in milliseconds. */
  recordTTFT(ms: number): void {
    this.#ttft.observe(ms)
  }

  /** Records one end-to-end request latency in milliseconds. */
  recordLatency(ms: number): void {
    this.#latency.observe(ms)
  }

  /** Adds input and output token counts (per call or in bulk). */
  recordTokens(input: number, output: number): void {
    this.#tokensIn.inc(input)
    this.#tokensOut.inc(output)
  }

  /** Snapshot of the GenAI aggregations. */
  snapshot(): GenAIMetricsSnapshot {
    return {
      ttft: this.#ttft.snapshot(),
      latency: this.#latency.snapshot(),
      tokensIn: this.#tokensIn.value,
      tokensOut: this.#tokensOut.value,
    }
  }
}
