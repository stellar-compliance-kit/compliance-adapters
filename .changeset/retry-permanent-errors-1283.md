---
'sanctions-oracle': patch
---

Do not retry permanent errors in `withRetry`: the new `shouldRetry` option
(defaults to the exported `defaultShouldRetry`) fails fast on HTTP 4xx
responses other than 408/429, on open circuit breakers (`CircuitOpenError`)
and on validation-style errors, instead of burning attempts that cannot
succeed. `withRetry` now delegates to `retryWithBackoff` from
`@compliance-adapters/backoff`, so `signal`, `maxElapsedMs` and `onRetry` are
also accepted.
