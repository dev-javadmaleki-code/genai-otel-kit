/**
 * W3C Trace Context / OpenTelemetry-compatible identifier generation.
 *
 * Identifiers are random hexadecimal strings derived from `node:crypto`
 * `randomBytes` — no runtime dependencies, no shared state.
 */

import { randomBytes } from 'node:crypto'

/** Byte length of a trace id (W3C `traceparent`: 16 bytes = 32 hex chars). */
const TRACE_ID_BYTES = 16

/** Byte length of a span id (W3C `traceparent`: 8 bytes = 16 hex chars). */
const SPAN_ID_BYTES = 8

/** A well-formed trace id: exactly 32 lowercase hex characters. */
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/

/** A well-formed span id: exactly 16 lowercase hex characters. */
const SPAN_ID_PATTERN = /^[0-9a-f]{16}$/

/**
 * Generates a fresh trace id: 32 lowercase hexadecimal characters
 * (128 random bits), matching the W3C Trace Context `trace-id` format.
 */
export function newTraceId(): string {
  return randomBytes(TRACE_ID_BYTES).toString('hex')
}

/**
 * Generates a fresh span id: 16 lowercase hexadecimal characters
 * (64 random bits), matching the W3C Trace Context `parent-id` format.
 */
export function newSpanId(): string {
  return randomBytes(SPAN_ID_BYTES).toString('hex')
}

/**
 * Returns `true` when `id` is a well-formed trace id: exactly 32 lowercase
 * hex characters and not the all-zero value, which W3C reserves as invalid.
 */
export function isValidTraceId(id: string): boolean {
  return TRACE_ID_PATTERN.test(id) && !isAllZeros(id)
}

/**
 * Returns `true` when `id` is a well-formed span id: exactly 16 lowercase
 * hex characters and not the all-zero value, which W3C reserves as invalid.
 */
export function isValidSpanId(id: string): boolean {
  return SPAN_ID_PATTERN.test(id) && !isAllZeros(id)
}

function isAllZeros(id: string): boolean {
  for (let i = 0; i < id.length; i++) {
    if (id.charCodeAt(i) !== 48) return false
  }
  return true
}
