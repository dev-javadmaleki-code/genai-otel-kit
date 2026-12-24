import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { isValidSpanId, isValidTraceId, newSpanId, newTraceId } from '../../src/ids.js'

const HEX32 = /^[0-9a-f]{32}$/
const HEX16 = /^[0-9a-f]{16}$/

describe('newTraceId', () => {
  it('returns 32 lowercase hex characters', () => {
    for (let i = 0; i < 100; i++) {
      expect(newTraceId()).toMatch(HEX32)
    }
  })

  it('produces unique ids across 1000 draws', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newTraceId()))
    expect(ids.size).toBe(1000)
  })

  it('is never the all-zero id', () => {
    for (let i = 0; i < 100; i++) {
      expect(newTraceId()).not.toBe('0'.repeat(32))
    }
  })
})

describe('newSpanId', () => {
  it('returns 16 lowercase hex characters', () => {
    for (let i = 0; i < 100; i++) {
      expect(newSpanId()).toMatch(HEX16)
    }
  })

  it('produces unique ids across 1000 draws', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newSpanId()))
    expect(ids.size).toBe(1000)
  })
})

describe('isValidTraceId', () => {
  it('accepts generated trace ids', () => {
    for (let i = 0; i < 100; i++) {
      expect(isValidTraceId(newTraceId())).toBe(true)
    }
  })

  it('rejects ids that are too short or too long', () => {
    expect(isValidTraceId('a'.repeat(31))).toBe(false)
    expect(isValidTraceId('a'.repeat(33))).toBe(false)
    expect(isValidTraceId('')).toBe(false)
  })

  it('rejects uppercase hex', () => {
    expect(isValidTraceId('ABCDEF0123456789ABCDEF0123456789')).toBe(false)
  })

  it('rejects non-hex characters', () => {
    expect(isValidTraceId('z'.repeat(32))).toBe(false)
    expect(isValidTraceId('g'.repeat(32))).toBe(false)
  })

  it('rejects the all-zero id reserved by W3C', () => {
    expect(isValidTraceId('0'.repeat(32))).toBe(false)
  })
})

describe('isValidSpanId', () => {
  it('accepts generated span ids', () => {
    for (let i = 0; i < 100; i++) {
      expect(isValidSpanId(newSpanId())).toBe(true)
    }
  })

  it('rejects ids that are too short or too long', () => {
    expect(isValidSpanId('a'.repeat(15))).toBe(false)
    expect(isValidSpanId('a'.repeat(17))).toBe(false)
  })

  it('rejects uppercase and non-hex characters', () => {
    expect(isValidSpanId('ABCDEF0123456789')).toBe(false)
    expect(isValidSpanId('z'.repeat(16))).toBe(false)
  })

  it('rejects the all-zero id reserved by W3C', () => {
    expect(isValidSpanId('0'.repeat(16))).toBe(false)
  })
})

describe('id validity property', () => {
  const hexChar = fc.constantFrom(...'0123456789abcdef'.split(''))

  it('accepts exactly the 32-char lowercase hex strings that are not all zeros', () => {
    fc.assert(
      fc.property(fc.array(hexChar, { minLength: 32, maxLength: 32 }), (chars) => {
        const id = chars.join('')
        expect(isValidTraceId(id)).toBe(id !== '0'.repeat(32))
      })
    )
  })
})
