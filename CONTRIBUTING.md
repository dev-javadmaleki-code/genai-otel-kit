# Contributing

Thanks for considering a contribution to `genai-otel-kit`.

## Ground rules

- Be precise and technically direct; keep discussions focused on the change.
- All changes must keep the quality gates green:

```bash
npm run lint           # ESLint
npm run format:check   # Prettier
npm run typecheck      # tsc --noEmit
npm test -- --coverage # Vitest with thresholds (85/85/80/85)
npm run build          # tsup build + d.ts
```

## Workflow

1. **Discuss first for behavior changes.** Open an issue describing the use
   case before changing public API.
2. **Branch & commit.** Use Conventional Commit messages
   (`feat:`, `fix:`, `test:`, `docs:`, `bench:`, `chore:`, `ci:`).
3. **Tests required.** Bug fixes need a regression test that fails without the
   fix. New behavior needs unit coverage plus (where applicable) a
   property-based test.
4. **Docs required for public API changes.** Update `README.md` and
   `CHANGELOG.md` (Unreleased section).
5. **No real secrets in fixtures.** Redaction tests use obviously fake data
   (e.g. `4111111111111111`, `user@example.com`). Never commit real keys,
   tokens, or card numbers.

## Design constraints

- **Zero runtime dependencies** in `dependencies` — new runtime deps will be
  rejected.
- Redaction always runs before export: exporters must never receive
  un-redacted user content.
- No network I/O anywhere in `src/`; the only I/O is a local JSONL append in
  `JSONLFileExporter`.
- Prices in `DEFAULT_PRICING` are illustrative placeholders only — never copy
  real vendor price sheets into this repository.
- Spans are mutable, synchronous, and dependency-free by design; heavy
  features belong in real OTel SDKs, not here.

## Reporting bugs

Include: minimal reproduction (ideally a failing test), Node version, the
exporter in use (in-memory, console, JSONL), and expected vs actual behavior.
Never include real API keys or private credentials.
