# Examples

Runnable, fully offline examples against the built package. Build first,
then run:

```bash
npm run build
node examples/quick-start.mjs
```

- **quick-start.mjs** — traces one chat call (with token usage and a
  redacted request attribute) and one streaming call (TTFT, chunk count,
  estimated tokens) through a `TracingPipeline` into an in-memory exporter,
  then prints the exported snapshots. No network access or collector is
  required; swap `InMemoryExporter` for `ConsoleExporter` or
  `JSONLFileExporter` for production-style output.
