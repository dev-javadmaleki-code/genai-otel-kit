/**
 * genai-otel-kit — GenAI observability toolkit for Node.js.
 *
 * Public API surface. Everything else (`SpanInit` plumbing, private
 * internals) is intentionally not exported; import from the specific module
 * only if you know you need advanced escape hatches.
 */

export { isValidSpanId, isValidTraceId, newSpanId, newTraceId } from './ids.js'
export {
  Span,
  Tracer,
  spanSnapshot,
  type SpanAttributes,
  type SpanAttributeValue,
  type SpanEvent,
  type SpanInit,
  type SpanStatus,
  type StartSpanOptions,
  type TracerOptions,
} from './trace.js'
export {
  Redactor,
  defaultRules,
  luhnCheck,
  type RedactionRule,
  type RedactorOptions,
} from './redact.js'
export {
  ConsoleExporter,
  InMemoryExporter,
  JSONLFileExporter,
  TracingPipeline,
  toSpanRecord,
  type ConsoleExporterOptions,
  type JSONLFileExporterOptions,
  type SpanExporter,
  type SpanRecord,
  type TracingPipelineOptions,
} from './export.js'
export {
  estimateTokens,
  setLlmUsage,
  startLlmCallSpan,
  trackStream,
  type LlmCallOptions,
  type LlmOperation,
  type LlmUsage,
  type StreamChunk,
} from './llm.js'
export {
  CostTracker,
  CostTrackerError,
  DEFAULT_PRICING,
  type CostEstimate,
  type ModelPricing,
  type TokenUsage,
} from './cost.js'
export {
  Counter,
  GENAI_METRIC_NAMES,
  GenAIMetrics,
  Histogram,
  Meter,
  type GenAIMetricsSnapshot,
  type HistogramSnapshot,
  type MeterSnapshot,
} from './metrics.js'
