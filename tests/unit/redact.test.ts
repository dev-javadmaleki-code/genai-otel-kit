import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Redactor, defaultRules, luhnCheck } from '../../src/redact.js'

const redact = (input: string): string => {
  const out = new Redactor().apply(input)
  return typeof out === 'string' ? out : ''
}

describe('defaultRules', () => {
  it('returns rules ordered most specific first', () => {
    expect(defaultRules().map((rule) => rule.name)).toEqual([
      'bearer-token',
      'api-key-secret',
      'credit-card',
      'email',
      'ipv4',
      'phone',
    ])
  })

  it('returns a fresh array so callers cannot corrupt shared state', () => {
    const a = defaultRules()
    a.pop()
    expect(defaultRules()).toHaveLength(6)
  })
})

describe('email rule', () => {
  it('redacts email addresses', () => {
    expect(redact('contact user@example.com now')).toBe('contact [email] now')
    expect(redact('first.last+tag@sub.example.co.uk')).toBe('[email]')
  })

  it('leaves non-emails alone', () => {
    expect(redact('no at sign here')).toBe('no at sign here')
    expect(redact('user@localhost')).toBe('user@localhost')
    expect(redact('@example')).toBe('@example')
    // a local part must start with a word character — the rule anchors on
    // \b, so a leading dot does not form an email and stays untouched
    expect(redact('dots only .@a.example stays')).toBe('dots only .@a.example stays')
  })
})

describe('phone rule', () => {
  it('redacts E.164 numbers', () => {
    expect(redact('call +441632960961 please')).toBe('call [phone] please')
  })

  it('redacts common separated formats', () => {
    expect(redact('call +1 555 123 4567 now')).toBe('call [phone] now')
    expect(redact('call 555-123-4567 now')).toBe('call [phone] now')
    expect(redact('call (555) 123-4567 now')).toBe('call [phone] now')
    expect(redact('call 555.123.4567 now')).toBe('call [phone] now')
  })

  it('leaves dates, short numbers and unseparated identifiers alone', () => {
    expect(redact('on 2023-12-31 we shipped')).toBe('on 2023-12-31 we shipped')
    expect(redact('num 12345')).toBe('num 12345')
    expect(redact('id 5551234567 ok')).toBe('id 5551234567 ok')
  })
})

describe('ipv4 rule', () => {
  it('redacts IPv4 addresses', () => {
    expect(redact('connect 10.0.42.7 failed')).toBe('connect [ip] failed')
    expect(redact('route 192.168.1.100 down')).toBe('route [ip] down')
  })

  it('leaves invalid octets and 3-part versions alone', () => {
    expect(redact('nope 999.300.1.1')).toBe('nope 999.300.1.1')
    expect(redact('v1.2.3 ok')).toBe('v1.2.3 ok')
  })
})

describe('bearer token rule', () => {
  it('redacts Bearer tokens case-insensitively', () => {
    expect(redact('Authorization: Bearer abc123def456ghi789')).toBe('Authorization: [token]')
    expect(redact('bearer AbCdEfGhIjKl')).toBe('[token]')
  })

  it('leaves short tokens and other auth schemes alone', () => {
    expect(redact('bearer short')).toBe('bearer short')
    expect(redact('Basic dXNlcjpwYXNz')).toBe('Basic dXNlcjpwYXNz')
  })
})

describe('api-key secret rule', () => {
  it('redacts key-shaped secrets after sk/xoxb/ghp/api-key prefixes', () => {
    expect(redact('key sk-EXAMPLEEXAMPLEEXAMPLE123 leaked')).toBe('key [secret] leaked')
    expect(redact('xoxb-1234567890abcdef12')).toBe('[secret]')
    expect(redact('ghp_abcdefghijklmnopqrstuv')).toBe('[secret]')
    expect(redact('api_key=ABCDEFGHIJKLMNOPqrst')).toBe('[secret]')
    expect(redact("apikey: 'MMMMMMMMMMMMMMMM'")).toBe("[secret]'")
  })

  it('leaves short values and prefix-like words alone', () => {
    expect(redact('sk-short')).toBe('sk-short')
    expect(redact('skill: something sixteenchars')).toBe('skill: something sixteenchars')
    expect(redact('task: manage the deployment')).toBe('task: manage the deployment')
  })
})

describe('credit card rule', () => {
  it('redacts Luhn-valid 13-19 digit sequences', () => {
    expect(redact('pay 4111111111111111 now')).toBe('pay [card] now')
    expect(redact('pay 4111 1111 1111 1111 now')).toBe('pay [card] now')
    expect(redact('pay 4111-1111-1111-1111 now')).toBe('pay [card] now')
  })

  it('does not redact Luhn-invalid sequences (last digit changed)', () => {
    expect(redact('bad 4111111111111112 no')).toBe('bad 4111111111111112 no')
  })

  it('does not redact sequences outside 13-19 digits', () => {
    expect(redact('short 411111111111 no')).toBe('short 411111111111 no')
    const twenty = '41111111111111111111'
    expect(redact(`long ${twenty} no`)).toBe(`long ${twenty} no`)
  })

  it('does not fire inside longer digit runs', () => {
    expect(redact('id 41111111111111112 extra')).toBe('id 41111111111111112 extra')
  })
})

describe('rule interaction', () => {
  it('redacts multiple categories in one string', () => {
    expect(redact('Bearer abc123def456 user@example.com from 10.0.0.5')).toBe(
      '[token] [email] from [ip]'
    )
  })

  it('replaces every occurrence (global patterns)', () => {
    expect(redact('a@b.co and c@d.co')).toBe('[email] and [email]')
  })
})

describe('luhnCheck', () => {
  it('accepts the classic test numbers', () => {
    expect(luhnCheck('4111111111111111')).toBe(true)
    expect(luhnCheck('4111 1111 1111 1111')).toBe(true)
    expect(luhnCheck('79927398713')).toBe(true)
  })

  it('rejects invalid checksums', () => {
    expect(luhnCheck('4111111111111112')).toBe(false)
    expect(luhnCheck('1234567812345678')).toBe(false)
  })

  it('rejects too-short input', () => {
    expect(luhnCheck('')).toBe(false)
    expect(luhnCheck('7')).toBe(false)
  })
})

describe('Redactor#apply deep walking', () => {
  it('walks nested objects and arrays', () => {
    const input = {
      user: { contact: 'user@example.com', id: 42 },
      messages: ['email user@example.com', 7, { from: '10.0.0.9' }],
    }
    const out = new Redactor().apply(input)
    expect(out).toEqual({
      user: { contact: '[email]', id: 42 },
      messages: ['email [email]', 7, { from: '[ip]' }],
    })
  })

  it('never mutates the input structure', () => {
    const input = { a: { email: 'user@example.com' }, list: ['user@example.com'] }
    const before = JSON.stringify(input)
    new Redactor().apply(input)
    expect(JSON.stringify(input)).toBe(before)
  })

  it('returns new structures for objects and arrays it walked', () => {
    const inner = { email: 'user@example.com' }
    const input = { inner, list: ['x'] }
    const out = new Redactor().apply(input)
    expect(out).not.toBe(input)
    expect((out as typeof input).inner).not.toBe(inner)
    expect((out as typeof input).list).not.toBe(input.list)
  })

  it('only transforms string values, never keys', () => {
    const out = new Redactor().apply({ 'user@example.com': 7 })
    expect(out).toEqual({ 'user@example.com': 7 })
  })

  it('passes primitives, null, undefined and non-plain objects through', () => {
    const date = new Date(0)
    const red = new Redactor()
    expect(red.apply(null)).toBeNull()
    expect(red.apply(undefined)).toBeUndefined()
    expect(red.apply(42)).toBe(42)
    expect(red.apply(true)).toBe(true)
    expect(red.apply(date)).toBe(date)
  })

  it('handles cyclic structures without recursion errors', () => {
    const input: Record<string, unknown> = { email: 'user@example.com' }
    input.self = input
    const out = new Redactor().apply(input) as Record<string, unknown>
    expect(out.email).toBe('[email]')
    expect(out.self).toBe(out)

    const loop: unknown[] = ['user@example.com']
    loop.push(loop)
    const loopOut = new Redactor().apply(loop) as unknown[]
    expect(loopOut[0]).toBe('[email]')
    expect(loopOut[1]).toBe(loopOut)
  })
})

describe('Redactor configuration', () => {
  it('keysToSkip exempts exact keys while other keys are still redacted', () => {
    const redactor = new Redactor({ keysToSkip: ['traceId', 'spanId'] })
    const input = {
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: '0123456789abcdef',
      note: 'user@example.com',
    }
    expect(redactor.apply(input)).toEqual({
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: '0123456789abcdef',
      note: '[email]',
    })
  })

  it('keysToSkip is exact and case-sensitive', () => {
    const redactor = new Redactor({ keysToSkip: ['EMAIL'] })
    expect(redactor.apply({ email: 'user@example.com' })).toEqual({ email: '[email]' })
  })

  it('enabled: false returns values unchanged', () => {
    const redactor = new Redactor({ enabled: false })
    const input = { a: 'user@example.com', b: ['Bearer abcdefghijkl'] }
    expect(redactor.apply(input)).toEqual(input)
  })

  it('custom rules replace the defaults', () => {
    const redactor = new Redactor({
      rules: [{ name: 'codename', pattern: /\bFALCON\b/g, replacement: '[codename]' }],
    })
    expect(redactor.apply('agent FALCON reported')).toBe('agent [codename] reported')
    expect(redactor.apply('user@example.com')).toBe('user@example.com')
  })

  it('guards can veto a regex match', () => {
    const redactor = new Redactor({
      rules: [
        {
          name: 'even-digits',
          pattern: /\d+/g,
          replacement: '[n]',
          guard: (m) => Number(m) % 2 === 0,
        },
      ],
    })
    expect(redactor.apply('a 12 b 13 c 40')).toBe('a [n] b 13 c [n]')
  })
})

describe('redaction properties', () => {
  // Alphabet deliberately cannot spell any rule keyword or digit pattern.
  const quietChar = fc.constantFrom(...'cdfjkmqvwyz'.split(''))

  it('leaves keyword-free, digit-free strings untouched', () => {
    fc.assert(
      fc.property(fc.string({ unit: quietChar, minLength: 0, maxLength: 60 }), (s) => {
        expect(new Redactor().apply(s)).toBe(s)
      })
    )
  })

  it('is idempotent: redacting twice equals redacting once', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'grapheme', minLength: 0, maxLength: 80 }),
        fc.constantFrom('user@example.com', 'Bearer abcdefghijklmn', '4111111111111111'),
        (a, b) => {
          const once = new Redactor().apply(a + b)
          expect(new Redactor().apply(once)).toEqual(once)
        }
      )
    )
  })

  it('luhnCheck ignores separators exactly like digit stripping', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...'0123456789- '.split('')), { minLength: 0, maxLength: 30 }),
        (chars) => {
          const s = chars.join('')
          expect(luhnCheck(s)).toBe(luhnCheck(s.replace(/\D/g, '')))
        }
      )
    )
  })
})
