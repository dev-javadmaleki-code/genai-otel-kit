/**
 * Privacy-aware redaction for telemetry payloads.
 *
 * Redaction runs **before export**: `TracingPipeline` snapshots every finished
 * span and pushes its attributes, event attributes, and status message
 * through a {@link Redactor}. Only string *values* are transformed — object
 * keys and non-string values pass through untouched — and the input is never
 * mutated: `apply` always returns fresh structures for objects and arrays it
 * walked.
 */

/**
 * A named redaction rule: a regular expression applied to string values plus
 * the replacement inserted for each match.
 */
export interface RedactionRule {
  /** Rule name (e.g. `email`), used in documentation and diagnostics. */
  name: string
  /**
   * Pattern applied to string values. Use the `g` flag to replace every
   * occurrence; without it only the first occurrence is replaced.
   */
  pattern: RegExp
  /** Replacement text inserted for each accepted match. */
  replacement: string
  /**
   * Optional predicate: a match is only replaced when the guard returns
   * `true`. Used by the credit-card rule to require a passing Luhn checksum
   * and by the phone rule to reject date-shaped strings.
   */
  guard?: (match: string) => boolean
}

/**
 * Validates a digit sequence with the Luhn checksum algorithm (mod 10).
 * Non-digit characters — spaces, dashes — are ignored before validating, so
 * `"4111 1111 1111 1111"` and `"4111111111111111"` are equivalent. Sequences
 * shorter than two digits are invalid.
 */
export function luhnCheck(digits: string): boolean {
  const cleaned = digits.replace(/\D/g, '')
  if (cleaned.length < 2) return false
  let sum = 0
  let double = false
  for (let i = cleaned.length - 1; i >= 0; i--) {
    let digit = cleaned.charCodeAt(i) - 48
    if (double) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
    double = !double
  }
  return sum % 10 === 0
}

/** Guards the phone rule against date-shaped strings such as `2023-12-31`. */
function looksLikeDate(match: string): boolean {
  return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(match)
}

/** Guards rules by total digit count (used by the phone rule). */
function digitCount(match: string): number {
  return match.replace(/\D/g, '').length
}

/**
 * Default redaction rules, ordered most-specific-first:
 *
 * 1. `bearer-token` — `Authorization: Bearer …`-style tokens → `[token]`
 * 2. `api-key-secret` — `sk-…`, `xoxb-…`, `ghp_…`, `api_key=…` shaped
 *    secrets (16+ key chars) → `[secret]`
 * 3. `credit-card` — 13–19 digit sequences passing the Luhn checksum →
 *    `[card]`
 * 4. `email` → `[email]`
 * 5. `ipv4` → `[ip]`
 * 6. `phone` — E.164 and common separated formats (9–15 digits, not
 *    date-shaped) → `[phone]`
 *
 * The order matters: longer, keyword-anchored patterns run before looser
 * digit-based ones so a Luhn-valid card is never mistaken for a phone number.
 */
export function defaultRules(): RedactionRule[] {
  return [
    {
      name: 'bearer-token',
      pattern: /\bbearer\s+[a-z0-9._~+/=-]{8,}/gi,
      replacement: '[token]',
    },
    {
      name: 'api-key-secret',
      pattern: /\b(?:sk|xoxb|ghp|api[_-]?key)["'=\s:_-]+[a-z0-9_-]{16,}/gi,
      replacement: '[secret]',
    },
    {
      name: 'credit-card',
      pattern: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g,
      replacement: '[card]',
      guard: (match) => {
        const digits = digitCount(match)
        return digits >= 13 && digits <= 19 && luhnCheck(match)
      },
    },
    {
      name: 'email',
      pattern: /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi,
      replacement: '[email]',
    },
    {
      name: 'ipv4',
      pattern:
        /(?<!\d)(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?!\d)/g,
      replacement: '[ip]',
    },
    {
      name: 'phone',
      pattern:
        /(?<!\w)(?:\+\d{1,3}[\s().-]?)?\(?\d{2,4}\)?(?:[\s().-]+\d{2,4}){2,3}(?!\w)|(?<!\w)\+\d{7,15}(?!\w)/g,
      replacement: '[phone]',
      guard: (match) => {
        const digits = digitCount(match)
        if (digits < 9 || digits > 15) return false
        return !looksLikeDate(match)
      },
    },
  ]
}

/** Options accepted by the `Redactor` constructor. */
export interface RedactorOptions {
  /** Rules to apply, most-specific-first. Defaults to {@link defaultRules}. */
  rules?: RedactionRule[]
  /**
   * When `false`, `apply` returns values unchanged (still without mutating
   * the input). Defaults to `true`.
   */
  enabled?: boolean
  /**
   * Object keys whose values are copied through untouched, e.g.
   * `['traceId', 'spanId']` for identifiers you control. Matching is exact
   * and case-sensitive.
   */
  keysToSkip?: string[]
}

/**
 * Deep-walking value redactor. `apply` returns a redacted copy: objects and
 * arrays are rebuilt, only string values are transformed, `keysToSkip` keys
 * are copied as-is, and cyclic structures are handled without infinite
 * recursion.
 */
export class Redactor {
  /** Rules in application order (most specific first). */
  readonly rules: RedactionRule[]
  /** Whether redaction is active. */
  readonly enabled: boolean
  /** Exact key names exempt from transformation. */
  readonly keysToSkip: ReadonlySet<string>

  constructor(opts: RedactorOptions = {}) {
    this.rules = opts.rules ?? defaultRules()
    this.enabled = opts.enabled ?? true
    this.keysToSkip = new Set(opts.keysToSkip ?? [])
  }

  /**
   * Returns a redacted copy of `value`. Strings are matched against every
   * rule in order; objects and arrays are walked depth-first; `undefined`,
   * `null`, numbers, booleans, and non-plain objects (dates, maps, class
   * instances) are returned as-is. The input is never mutated.
   */
  apply(value: unknown): unknown {
    if (!this.enabled) return value
    return this.#apply(value, new WeakMap())
  }

  /**
   * Applies every rule, in order, to a single string. Exposed for direct use
   * on message texts; the pipeline applies it through `apply`.
   */
  applyToString(value: string): string {
    let out = value
    for (const rule of this.rules) {
      out = out.replace(rule.pattern, (match) =>
        rule.guard !== undefined && !rule.guard(match) ? match : rule.replacement
      )
    }
    return out
  }

  #apply(value: unknown, seen: WeakMap<object, unknown>): unknown {
    if (typeof value === 'string') return this.applyToString(value)
    if (Array.isArray(value)) {
      const cachedArray = seen.get(value)
      if (cachedArray !== undefined) return cachedArray
      const list: unknown[] = []
      seen.set(value, list)
      for (const item of value) list.push(this.#apply(item, seen))
      return list
    }
    if (isPlainObject(value)) {
      const cached = seen.get(value)
      if (cached !== undefined) return cached
      const copy: Record<string, unknown> = {}
      seen.set(value, copy)
      for (const [key, child] of Object.entries(value)) {
        copy[key] = this.keysToSkip.has(key) ? child : this.#apply(child, seen)
      }
      return copy
    }
    return value
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
