/**
 * Token-cost estimation from an operator-supplied price sheet.
 *
 * `DEFAULT_PRICING` contains deliberately **illustrative placeholder
 * entries** (`example-standard`, `example-premium`, `example-mini`) — they
 * are round numbers chosen to make arithmetic obvious in examples and tests.
 * They are NOT real vendor prices. Supply your real price sheet via the
 * `CostTracker` constructor or `registerModel` before using estimates for
 * anything that touches money.
 */

/** Thrown by `CostTracker#estimate` for models without registered pricing. */
export class CostTrackerError extends Error {
  /** Models that had pricing registered when the error was thrown. */
  readonly knownModels: readonly string[]

  constructor(message: string, knownModels: readonly string[]) {
    super(message)
    this.name = 'CostTrackerError'
    this.knownModels = knownModels
  }
}

/** Price of one model: cost per 1M input and output tokens. */
export interface ModelPricing {
  /** Price per 1,000,000 input tokens (USD). */
  inputPer1M: number
  /** Price per 1,000,000 output tokens (USD). */
  outputPer1M: number
}

/** Token counts for one call, as reported by the provider. */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
}

/** Result of a cost estimation. All costs are USD. */
export interface CostEstimate {
  model: string
  inputTokens: number
  outputTokens: number
  inputCost: number
  outputCost: number
  totalCost: number
  currency: 'USD'
}

/**
 * ILLUSTRATIVE placeholder price sheet — not real vendor pricing.
 *
 * Operators must supply a real price sheet (constructor argument or
 * `CostTracker#registerModel`) matching the models they actually call and
 * keep it in sync with their provider's current rates. These fake entries
 * exist so that examples and tests have obvious arithmetic (1M tokens at
 * `example-standard` = 5 USD in, 15 USD out).
 */
export const DEFAULT_PRICING: Record<string, ModelPricing> = {
  'example-standard': { inputPer1M: 5, outputPer1M: 15 },
  'example-premium': { inputPer1M: 15, outputPer1M: 60 },
  'example-mini': { inputPer1M: 0.15, outputPer1M: 0.6 },
}

/**
 * Estimates call costs from token counts and a price sheet.
 *
 * The tracker owns a private copy of the pricing table: mutating the object
 * passed to the constructor afterwards has no effect, and `registerModel` is
 * the supported way to add or replace entries.
 */
export class CostTracker {
  readonly #pricing: Map<string, ModelPricing>

  constructor(pricing: Record<string, ModelPricing> = DEFAULT_PRICING) {
    this.#pricing = new Map(
      Object.entries(pricing).map(([model, entry]) => [model, { ...entry }] as const)
    )
  }

  /** Registers (or replaces) pricing for one model. Returns `this`. */
  registerModel(model: string, pricing: ModelPricing): this {
    this.#pricing.set(model, { ...pricing })
    return this
  }

  /** Models with pricing registered, sorted for stable error messages. */
  get models(): string[] {
    return [...this.#pricing.keys()].sort()
  }

  /**
   * Estimates the cost of one call. Costs are linear in tokens:
   * `tokens / 1_000_000 * price`. Unknown models throw a
   * {@link CostTrackerError} whose message lists every known model.
   */
  estimate(model: string, usage: TokenUsage): CostEstimate {
    const pricing = this.#pricing.get(model)
    if (pricing === undefined) {
      const known = this.models
      throw new CostTrackerError(
        `Unknown model "${model}". Known models: ${known.length > 0 ? known.join(', ') : '(none)'}`,
        known
      )
    }
    const inputCost = (usage.inputTokens / 1_000_000) * pricing.inputPer1M
    const outputCost = (usage.outputTokens / 1_000_000) * pricing.outputPer1M
    return {
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      inputCost,
      outputCost,
      totalCost: inputCost + outputCost,
      currency: 'USD',
    }
  }
}
