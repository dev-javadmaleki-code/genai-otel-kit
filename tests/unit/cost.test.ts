import { describe, expect, it } from 'vitest'
import { CostTracker, CostTrackerError, DEFAULT_PRICING } from '../../src/cost.js'

describe('DEFAULT_PRICING', () => {
  it('contains only the three illustrative placeholder models', () => {
    expect(Object.keys(DEFAULT_PRICING).sort()).toEqual([
      'example-mini',
      'example-premium',
      'example-standard',
    ])
    expect(DEFAULT_PRICING['example-standard']).toEqual({ inputPer1M: 5, outputPer1M: 15 })
    expect(DEFAULT_PRICING['example-premium']).toEqual({ inputPer1M: 15, outputPer1M: 60 })
    expect(DEFAULT_PRICING['example-mini']).toEqual({ inputPer1M: 0.15, outputPer1M: 0.6 })
  })
})

describe('CostTracker#estimate', () => {
  it('computes linear costs from the price sheet', () => {
    const tracker = new CostTracker()
    const estimate = tracker.estimate('example-standard', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    })
    expect(estimate).toEqual({
      model: 'example-standard',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      inputCost: 5,
      outputCost: 15,
      totalCost: 20,
      currency: 'USD',
    })
  })

  it('scales fractions of a million tokens', () => {
    const tracker = new CostTracker()
    const estimate = tracker.estimate('example-standard', {
      inputTokens: 500_000,
      outputTokens: 0,
    })
    expect(estimate.inputCost).toBe(2.5)
    expect(estimate.outputCost).toBe(0)
    expect(estimate.totalCost).toBe(2.5)
  })

  it('handles sub-dollar per-million pricing', () => {
    const tracker = new CostTracker()
    const estimate = tracker.estimate('example-mini', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    })
    expect(estimate.inputCost).toBeCloseTo(0.15, 10)
    expect(estimate.outputCost).toBeCloseTo(0.6, 10)
    expect(estimate.totalCost).toBeCloseTo(0.75, 10)
  })

  it('throws CostTrackerError for unknown models, listing known models', () => {
    const tracker = new CostTracker()
    expect(() => tracker.estimate('mystery-model', { inputTokens: 1, outputTokens: 1 })).toThrow(
      CostTrackerError
    )
    try {
      tracker.estimate('mystery-model', { inputTokens: 1, outputTokens: 1 })
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      const error = err as CostTrackerError
      expect(error.message).toContain('mystery-model')
      expect(error.message).toContain('example-standard')
      expect(error.message).toContain('example-premium')
      expect(error.message).toContain('example-mini')
      expect(error.knownModels).toEqual(['example-mini', 'example-premium', 'example-standard'])
    }
  })

  it('works with a caller-supplied price sheet', () => {
    const tracker = new CostTracker({ 'my-internal-model': { inputPer1M: 2, outputPer1M: 8 } })
    const estimate = tracker.estimate('my-internal-model', {
      inputTokens: 250_000,
      outputTokens: 125_000,
    })
    expect(estimate.inputCost).toBe(0.5)
    expect(estimate.outputCost).toBe(1)
    expect(estimate.totalCost).toBe(1.5)
    expect(() => tracker.estimate('example-standard', { inputTokens: 1, outputTokens: 1 })).toThrow(
      CostTrackerError
    )
  })
})

describe('CostTracker#registerModel', () => {
  it('adds new models that can be estimated immediately', () => {
    const tracker = new CostTracker()
    expect(tracker.models).not.toContain('my-model')
    tracker.registerModel('my-model', { inputPer1M: 1, outputPer1M: 3 })
    expect(tracker.models).toContain('my-model')
    const estimate = tracker.estimate('my-model', { inputTokens: 2_000_000, outputTokens: 0 })
    expect(estimate.totalCost).toBe(2)
  })

  it('replaces pricing for existing models and returns this for chaining', () => {
    const tracker = new CostTracker()
    const returned = tracker.registerModel('example-standard', { inputPer1M: 10, outputPer1M: 20 })
    expect(returned).toBe(tracker)
    const estimate = tracker.estimate('example-standard', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    })
    expect(estimate.inputCost).toBe(10)
    expect(estimate.outputCost).toBe(20)
  })

  it('does not mutate the pricing object passed to the constructor', () => {
    const sheet = { 'shared-model': { inputPer1M: 1, outputPer1M: 1 } }
    const tracker = new CostTracker(sheet)
    sheet['shared-model'].inputPer1M = 999
    expect(
      tracker.estimate('shared-model', { inputTokens: 1_000_000, outputTokens: 0 }).inputCost
    ).toBe(1)
  })

  it('does not mutate DEFAULT_PRICING when used as the default sheet', () => {
    const tracker = new CostTracker()
    tracker.registerModel('example-mini', { inputPer1M: 123, outputPer1M: 456 })
    expect(DEFAULT_PRICING['example-mini']).toEqual({ inputPer1M: 0.15, outputPer1M: 0.6 })
  })
})

describe('CostTracker#models', () => {
  it('lists registered models in a stable sorted order', () => {
    const tracker = new CostTracker()
    tracker.registerModel('zz-model', { inputPer1M: 1, outputPer1M: 1 })
    expect(tracker.models).toEqual([
      'example-mini',
      'example-premium',
      'example-standard',
      'zz-model',
    ])
  })

  it('lists known models in the error of an empty tracker', () => {
    const tracker = new CostTracker({})
    try {
      tracker.estimate('anything', { inputTokens: 0, outputTokens: 0 })
      expect.unreachable('estimate should have thrown')
    } catch (err) {
      const error = err as CostTrackerError
      expect(error.knownModels).toEqual([])
      expect(error.message).toContain('(none)')
    }
  })
})
